# 请外援 · Qask Workbench

在 DSH 或 Pi 里让多个模型一起做项目。可以把同一个问题发给几个模型，对比回复和代码改动后选一路继续；也可以给各窗口分配不同模块，在独立 Git 工作树里并行开发，再把需要的改动合回目标分支。两个插件都支持同屏使用多个 AI 网站。

| 你在用什么 | 如何开始 |
| --- | --- |
| DeepSeek Harness Desktop | 安装 `dsh-qask`，在 DSH 侧栏打开「请外援」。[安装与用法](dsh-plugin/README.md) |
| Pi | 从本仓安装 `pi-plugin`，在终端输入 `/qask` 接续当前会话，或用 `/qask new` 打开独立工作台。[安装与用法](pi-plugin/README.md) |

如果只想在桌面上并排使用 AI 网站，可以直接安装 [Qask 桌面版](https://github.com/CYK16688/Qask)。

## 开发与发布

`workbench-core/` 管理广播、结果、工作树和合入，`workbench-ui/` 提供共享界面。`dsh-plugin/` 和 `pi-plugin/` 分别接入各自宿主的会话、模型、审批和原生交互。两个插件各自维护版本号、依赖锁文件和安装包。

从仓库根目录运行目标插件的命令。开发两个插件时使用 Node.js 22.19 或更高版本。

```sh
npm ci --prefix dsh-plugin
npm run verify --prefix dsh-plugin

npm ci --prefix pi-plugin
npm run verify --prefix pi-plugin
```

发布从本仓源码构建，每个插件包都附带对应源码与许可证。[发布流程](dsh-plugin/docs/release.md) · [工作台架构](docs/workbench-architecture.md) · [许可证](LICENSE)

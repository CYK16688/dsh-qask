# 请外援 · dsh-qask

「请外援」是 DeepSeek Harness Desktop 的多模型工作台，可以把同一项目的不同模块分给多个模型并行开发，完成后按需合入提交，也可以把同一个问题交给不同模型，比较各自的方案后更快选定做法，还能同屏使用多个 AI 网站，一次输入、对照回答。

## 三种用法

- **同题对比**　把同一个问题发给多个窗口。它们可以各自出方案，也可以各自试做。并排比较回复、文件改动和已有测试记录，选一路继续。
- **并行分工**　给每个窗口发不同任务，比如一窗修功能、一窗补测试。新增窗口在各自的 Git 工作树里工作，提交后可以分别合入，也可以一起预览并合入目标分支。
- **网页多开**　从工作区菜单或工作台顶部打开 **网页对话**，并排使用常用 AI 网站，可以把同一条消息广播给所选网页。自定义网站会先填入文字，再由你在网页里发送。

![请外援的双窗布局，两个 DSH 原生会话并排，底部是共用的广播栏](https://cdn.jsdelivr.net/npm/dsh-qask@latest/media/hero.png)

## 安装

第一次使用时，先打开一次 DeepSeek Harness Desktop，再完全退出。用 DSH 自带的 `dsh` 安装。

```sh
dsh plugin --profile desktop add dsh-qask
```

使用自定义配置时，把 `desktop` 换成对应的 profile 名称。安装后重新打开 DSH，在侧栏或项目菜单选择 **请外援**。

## 开始使用

打开工作台后选一个项目，在各窗选好模型。原生多窗需要 Git 和至少一个提交。首次缺少 Git 仓库或提交时，确认后插件会准备 Git 和工作树。

也可以在当前会话的输入区动作列表选 **请外援**。第一窗保留原会话，之后可用 **带回原对话** 把选中的结果交回原会话继续处理。

macOS 桌面验收使用 DSH Desktop 0.2.2-rc.5。Linux 已运行回归和打包检查，Windows 桌面端待验收。

[使用指南](docs/user-guide.md) · [安装排查与发布](docs/release.md) · [npm](https://www.npmjs.com/package/dsh-qask)

## 许可证

[AGPL-3.0-or-later](https://github.com/CYK16688/qask-plugins/blob/main/LICENSE) · [归属声明](https://github.com/CYK16688/qask-plugins/blob/main/NOTICE) · [商业授权](https://github.com/CYK16688/qask-plugins/blob/main/COMMERCIAL-LICENSE.md)

发布包的 `release-source/` 包含对应源码和构建脚本。

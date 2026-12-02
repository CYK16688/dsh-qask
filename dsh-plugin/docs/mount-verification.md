# DSH 装载验证

在插件目录运行 `npm ci` 和 `npm test`。测试会重新构建宿主入口 `lib/index.js` 和浏览器入口 `lib/dsh-client.js`。浏览器入口必须向 `window.__ModuleLoader__` 注册 `dsh-qask`，由宿主提供 React。

在 macOS 日常 Desktop 安装时，先退出 DSH，再从插件目录运行安装脚本。

```sh
npm run install:desktop
```

安装脚本会构建插件并通过 DSH 自带的 CLI 将桌面配置指向一份按内容哈希命名的快照。重开 DSH 后可从侧栏进入「请外援」。插件自己的 `cordis.patch.yml` 注册宿主入口。卸载时先退出 DSH，再用其自带 CLI 执行 `dsh plugin --profile desktop remove dsh-qask`。

测试 Desktop 时，可以把 `DSH_HOME` 和 Electron `--user-data-dir` 分别指向临时目录。首次启动会初始化 Desktop profile，退出该测试实例后再用 CLI 安装插件。

验收时从 DSH 侧栏打开「多窗格」，用临时 Git 仓库中的会话作为工作台。创建两格并切换布局。分别发送单格消息、广播给全部和广播给选中会话，核对两格的对话记录。给一格切换工作树后，用该会话的目录工具读取实际目录。最后关闭再打开面板，确认窗格、布局和历史能恢复。移除最后一格后确认界面为空，Git 工作树仍在。

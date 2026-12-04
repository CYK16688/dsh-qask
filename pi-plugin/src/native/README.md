# 原生组件

## Linux 写入沙箱

发布包携带 x86-64 和 ARM64 的静态可执行文件。用户安装 Pi 扩展后即可运行内核能力探测。Linux 必须允许当前用户建立用户、挂载、进程、网络、IPC 和 UTS 命名空间。系统策略拒绝建立隔离环境时，工作台保持只读。

开发者修改 `sandbox_linux.go` 后，从仓库根目录执行 `sh pi-plugin/scripts/build-linux-sandbox.sh` 重建两个架构。仓库中的文件使用 Go 1.26.2 及其标准库编译，关闭了 Cgo。Go 运行时的许可见同目录的 `GO-LICENSE`。

在允许用户命名空间的 Linux 上，进入 `pi-plugin` 执行 `QASK_REQUIRE_WORKSPACE_SANDBOX=1 node scripts/test-isolated.mjs test/pi-sandbox.mjs`。该测试验证写入审批、文件和网络的隔离、取消命令以及后台进程的回收。

## macOS 网页窗口

从仓库根目录执行 `sh pi-plugin/scripts/build-native-web.sh`，使用 Apple 工具链重建通用的 AppKit/WebKit 窗口。共享的进程检查与系统沙箱入口可用 `sh workbench-core/src/native/build-darwin.sh` 重建。两个插件的常规构建直接打包已有二进制。

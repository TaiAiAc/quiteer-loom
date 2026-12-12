---
description: 检查 Flutter 设备，连接本机 Dart VM Service，区分已选会话异常和完整历史日志。
---

# Flutter / Dart 调试

## 场景

桌面端能发现手机，应用却没有响应时，先核对设备 ID，再检查当前调试会话。`flutter-dart` 只读查询设备、虚拟机和存活的 isolate（Dart 隔离执行单元），不会替你启动应用。

## 依赖

在「插件 → 研发诊断与工具 → Flutter / Dart 调试」打开「环境体检」。需要 Flutter SDK、配套 Dart SDK 和 Dart MCP。VM Service 查询需要 Node.js 22 或更高版本。若守护进程找不到 SDK，在「配置」中把 `flutterBin` 设为 Flutter 可执行文件的完整路径。

## 一步验证

启用插件，在目标项目根目录运行。

```sh
shadow-check plugin flutter-dart devices --json
```

检查 `devices` 中的名称和 ID。若配置了 `targetDeviceId`，还应看到 `targetAvailable` 为 `true`。

要定位运行时异常，手动启动 `flutter run --print-dtd`。把终端给出的 **Dart VM Service** 本机地址填入 `vmServiceUri`，保留鉴权路径，避免分享完整地址。**Dart Tooling Daemon** 地址供 Dart MCP 客户端使用。依次运行以下查询，先确认 `status` 为 `connected`。

```sh
shadow-check plugin flutter-dart session-status --json
shadow-check plugin flutter-dart runtime-errors --json
```

## 常见报错

- **设备存在，但连接失败**　设备 ID 不能替代 VM Service 地址。应用重启后，重新复制当前会话带端口的本机 HTTP 或 WebSocket 地址。
- **异常列表为空**　检查范围仅含当前 isolate 的未处理异常。已退出的 isolate、框架历史报错和终端日志需要另行核对。

# Flutter / Dart 调试

插件市场使用协议 v1 的通用抽屉。Loom 的栈扫描在项目根目录及三层子目录内查找含 Flutter SDK 声明的 `pubspec.yaml`。安装 Flutter 时会同时获得 Dart SDK。将 SDK 安装到宿主仓库外并加入 `PATH`，或者在抽屉中设置 `flutterBin` 为 SDK 的 Flutter 入口。体检会检查版本和设备，向 Dart MCP 发起初始化并确认运行时错误工具可用。官方代理插件的启用状态读取 Codex 或 Claude Code 的用户配置。

## 附着到现有会话

1. 在 Flutter 应用目录由操作者运行 `flutter run --print-dtd`。需要指定设备时，使用 `flutter run -d <device-id> --print-dtd`。
2. 将终端中的 **Dart VM Service** 地址填入抽屉的 `vmServiceUri`。支持带鉴权路径的本机 HTTP 或 WebSocket URI。该设置作为凭据遮蔽。
3. 从仓库执行 `npm run build:ts`，再用下列入口读取会话。安装版可通过随包 Node 运行 `resources/plugins/flutter-dart/src/cli.mjs`，并指定宿主项目路径。

```sh
node modules/plugins/flutter-dart/src/cli.mjs devices --project /path/to/project
node modules/plugins/flutter-dart/src/cli.mjs session-status --project /path/to/project
node modules/plugins/flutter-dart/src/cli.mjs runtime-errors --project /path/to/project
node modules/plugins/flutter-dart/src/cli.mjs mcp-snippet --project /path/to/project
```

- `devices` 返回设备 JSON。设置 `targetDeviceId` 后，结果包含目标是否可用。
- `session-status` 通过 VM Service 的 `getVM` 确认连接并列出当前 isolate。
- `runtime-errors` 汇总当前 isolate 的未处理异常。已退出 isolate、Flutter 终端日志及过往框架异常超出这份快照的覆盖范围。
- `mcp-snippet` 返回 Codex、Claude Code、Cursor、VS Code 和 Gemini CLI 的配置。经确认后将对应片段合并到客户端**用户级**配置的 `dart` 条目。通过 [官方插件](https://github.com/flutter/agent-plugins) 配置的客户端可以复用其自带的 Dart MCP。客户端附着要使用终端上单独输出的 **Dart Tooling Daemon** 地址，然后选择对应应用。
- `autoHotReload` 默认允许在生成的 MCP 配置里使用官方 `hot_reload` 工具。设置为 `false` 会在片段中禁用该工具。Loom 的会话查询为只读操作。

体检和查询将结构化结果写到 `~/.cache/shadow-toolchain/<project-hash>/plugins/flutter-dart/`，遵循 Loom 的外置缓存根设置。每种操作只保留最新快照。抽屉中的清理操作会移除该插件的缓存。CLI 返回 JSON，失败时退出码为 1 并带有 `code`、`message` 和 `incomplete: true`。VM Service 查询需要 Node.js 22+。

## 验证

```sh
npm run build:ts
npx --no-install tsx --test modules/plugins/flutter-dart/test/plugin.test.ts
```

# Quiteer Loom

Quiteer Loom 是按项目启用插件的本地工作台。团队在桌面整理任务和资料，Agent 通过 CLI、MCP 或 Hooks 读取同一工作区的任务、诊断与排障证据。工作树零侵入，接入时无需改业务仓库的依赖或规则。不同机器上的工作区不会自动同步。

[下载桌面版](https://github.com/TaiAiAc/quiteer-loom/releases/latest) · [使用文档](https://taiaiac.github.io/quiteer-loom/) · [按岗位上手](./apps/docs/guide/roles.md) · [反馈问题](https://github.com/TaiAiAc/quiteer-loom/issues)

本文面向 **v0.4.0**，正式安装包以 Releases 标签为准。使用 v0.3.9 时先看[迁移指南](./apps/docs/guide/migrate-040.md)。

## 第一次使用

1. **安装并选项目。** 在 Releases 选择匹配本机架构的安装包。macOS 用 DMG，Windows 用 EXE 或 MSI，Linux 用 AppImage、DEB 或 RPM。[macOS 首次打开说明](./apps/docs/guide/getting-started.md#macos-首次允许打开)
2. **连接并写入。** 顶栏选择工作区，选岗位预设或最小工作台，点「连接」。核对目录和已连接状态，在「概览 → 工作区待办」添加「核对退款按钮文案」，记下返回的编号。
3. **验明项目。** 在插件中心确认 AI 接入（`ai-harness`）已启用，按[接入管理](./apps/docs/guide/harness-startup.md)配置并重载客户端。先调用 `get_daemon_status` 确认 daemon 在线且 `projectRoot` 指向刚才的项目，再调用 `list_todos` 读回编号和标题。离线也可能读到缓存。
4. **交叉核验。** 在同一项目根目录用下方 CLI 核对 `ok: true`、`result.projectRoot` 及相同编号和标题。若只有列表可读，请按[离线或错项目](./apps/docs/guide/troubleshooting.md)排查。

## 日常怎么用

7 类岗位用法对应 5 组预设。首次引导提供前 4 组，「跨端客户端」可在插件中心选择。打开[插件目录](./apps/docs/plugins/index.md)核对以下 12 个官方插件的依赖、权限与验证步骤。

| 分类 | 插件与 ID | 可以核对的结果 |
| --- | --- | --- |
| 协作与资料源 | 飞书表格 `quiteer-plugin-feishu-tables`、蓝湖原型 `lanhu-design` | 表格记录、任务包历史、原型页面与失败队列 |
| AI 接入与知识 | AI 接入 `ai-harness`、Context7 `context7`、Graphify `graphify` | 客户端配置、库文档、项目知识图谱 |
| 研发诊断与工具 | 前端项目诊断 `frontend-diagnostics`、Flutter / Dart `flutter-dart`、DBHub `dbhub`、Web / Electron 验证 `web-electron-verify` | 本轮错误与覆盖范围、分析结果、数据库结构、页面验证结果 |
| 研发运维与安全 | Sentry `sentry-observability`、端口雷达 `port-radar`、Git 安全 `git-safety` | 只读事件证据、端口占用者、文件租约和 worktree 重叠 |

`plugins/antigravity` 是客户端接入包，单独维护。工作区按本地路径区分，插件设置、缓存和客户端配置在工作树外。Git 快照使用独立引用 `refs/quiteer-snapshots/*`。[存储位置](./apps/docs/guide/architecture.md) · [命令与 MCP 对照](./apps/docs/reference/capabilities.md)

## 在终端使用

桌面包自带运行时。若终端 PATH 找不到 `shadow-check`，请按[独立 CLI 指南](./apps/docs/guide/getting-started.md)安装匹配版本，解压时保留旁边的 `quiteer-loom-runtime/`。首次使用 CLI 可先运行 `shadow-check bootstrap --project . --strict`。

```sh
shadow-check --version
shadow-check status --project . --json
shadow-check todo --project . --strict
shadow-check plugin list --project . --json
```

## 参与开发

准备 Node.js 22、Rust stable，以及当前系统的 [Tauri 2 构建依赖](https://v2.tauri.app/start/prerequisites/)。在仓库根目录运行以下命令。

```sh
npm ci
npm run build:ts
cargo build --release -p shadow-check
node scripts/prepare-sidecars.mjs --strict
npm run dev:desktop
```

工具链回归使用 `npm --workspace @shadow/module-toolchain test`，Rust 回归使用 `cargo test --workspace`。仅调整桌面布局时，可用 `npm run dev:ui` 在浏览器预览。需要实际 IPC、文件选择或守护进程时使用原生桌面。

[协作约定](./AGENTS.md) · [IPC 协议](./docs/protocol.md) · [插件 SDK](./docs/plugin-sdk.md) · [MIT 许可证](./LICENSE)

# CLI / MCP 全量参考（严格对照源码）

## 1. Rust CLI (`crates/shadow-check/src/main.rs`)

共 **12 个功能子命令**（另含 `help`），纯 Rust `std` 零第三方依赖编译：

| 子命令 | 运行方式 | 核心作用 |
| :--- | :--- | :--- |
| `shadow-check [check] [files...] [--fresh]` | IPC → Daemon | 查询聚合诊断（默认从 stdin 读取 Hook JSON；有错返回退出码 2，0 错误静默并附带待办提示） |
| `shadow-check context` | IPC → Daemon | 输出宿主项目技术栈、关键依赖版本、路径别名与脚本 |
| `shadow-check status` | IPC → Daemon | 输出 1 行守护进程与双通道引擎健康摘要 |
| `shadow-check impact <file>` | IPC → Daemon | 静态列出 `<file>` 导出符号与所有反向引用它的文件 |
| `shadow-check ipc-check` | IPC → Daemon | 静态校验前端 `invoke()` 与 Electron `ipcMain` / Tauri `#[tauri::command]` 后端注册是否对齐 |
| `shadow-check snapshot [label]` | IPC → Daemon | 创建零侵入 `refs/quiteer-snapshots/*` Git 安全快照 |
| `shadow-check task [task-id]` | IPC → Daemon | 列出或读取外部插件落盘的任务包（含本地去重截图路径） |
| `shadow-check sources` | IPC → Daemon | 列出当前工作区已预配置的外部数据源别名 |
| `shadow-check pull <alias>` | IPC → Daemon | 触发外部插件拉取并按迭代号/批次去重归档 |
| `shadow-check todo [add/done/rm]` | IPC → Daemon | 查询、新增、标完成或删除当前工作区待办（附带 `[img: <path>]`） |
| `shadow-check map [--focus <dir>] [--budget <n>]` | **纯本地 Rust 直出** | 遵循 `.gitignore` 生成带导出符号与 Token 预算控制的仓库地图 |
| `shadow-check skim <file>` | **纯本地 Rust 直出** | 剥离实现体与 Vue `<template>`/`<style>`，输出带行号的极简源码骨架 |

## 2. MCP Server (`modules/toolchain/src/mcp/server.ts`)

共注册 **19 个标准 MCP Tools**：

- **诊断与静态分析（5 个）**：`get_diagnostics`、`get_project_context`、`get_file_impact`、`check_ipc_bridge`、`get_daemon_status`
- **低 Token 读代码（2 个）**：`get_repo_map`、`read_code_skeleton`
- **工作区待办 CRUD（5 个）**：`list_todos`、`add_todo`、`update_todo`、`update_todo_status`、`delete_todo`
- **外部数据源与任务包（4 个）**：`list_sources`、`pull_source`、`report_back_source`、`get_task_packet`
- **安全与运行辅助（3 个）**：`create_snapshot`、`run_shadow_build`、`get_runtime_logs`

## 3. 已知边界与前提条件（实事求是）

- 桌面端发布包通过 `scripts/prepare-sidecars.mjs` + Tauri `externalBin/resources` 随包内置 `shadow-check`、`shadow-daemon`、`shadow-mcp` 与 `oxlint`/`@oxlint/migrate`（仅从源码自行编译时需本机 Node 18+ 与 Rust 工具链）。
- TypeScript 7.1 热通道依赖宿主或全局可用 TS 7.1 与 `@vue/content-mapper`，缺失时自动回退至 `vue-tsc --watch`。
- `Windows-MCP` 依赖本机 `uvx`（Python `uv`），`Peekaboo` 依赖 macOS 辅助功能/录屏授权与 `npx`。
- 飞书/MasterGo/蓝湖等外部能力需安装对应外部插件并配置个人凭证，核心仓库不内置任何业务账号或硬编码接口。

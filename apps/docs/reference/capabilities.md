# CLI / MCP 全量参考（严格对照源码）

## 1. Rust CLI (`crates/shadow-check/src/main.rs`)

运行 `shadow-check help` 可以查看本机版本的命令。项目命令支持 `--project <目录>`。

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

| `shadow-check build` | IPC → Shadow Build | 使用宿主安装的 Vite 或 Electron-Vite，在项目影子目录生成配置，成功后输出产物绝对路径 |
| `shadow-check dev start`、`dev logs`、`dev stop` | IPC → Shadow Dev | 启动回环开发服务、查看最近输出、回收子进程 |
| `shadow-check bootstrap`、`guard` | Hook | 会话启动时保活、编辑前按会话获取文件锁 |
| `shadow-check locks [unlock [file]]`、`overlaps` | IPC | 查询或释放锁，查找 worktree 的文件重叠 |
| `shadow-check release-notes [base-ref]` | Git | 汇总版本变更 |
| `shadow-check setup [all 或工具名]`、`rules [show 或 sync]` | 本机配置 | 配置 MCP、Hooks 与全局规则 |
| `shadow-check daemon [start、stop、status]`、`doctor` | 本机服务 | 守护进程生命周期与安装自检 |
| `shadow-check ui [--popout <module>]`、`telemetry` | 控制台 | 打开桌面页面，查询遥测 |
| `shadow-check ports [list 或 kill <pid>]`、`worktrees` | 本机状态 | 检查端口、进程或工作树 |
| `shadow-check workspaces [list 或 add <path> [name]]` | 工作区 | 管理工作区列表 |
| `shadow-check skills [list 或 install <id-or-source>]`、`plugins` | 扩展 | 管理技能、列出插件 |
| `shadow-check feishu [status、login、logout]` | 飞书 | 查询或更新用户授权 |

### v0.2.0 构建与开发

```bash
shadow-check build --project "$PROJECT"
shadow-check dev start --project "$PROJECT"
shadow-check dev logs --project "$PROJECT"
shadow-check dev stop --project "$PROJECT"
```

在包含项目 `package.json` 的目录运行。普通 Vite 使用支持 `--configLoader runner` 的版本。Electron-Vite 根据 `electron.vite.config.*` 识别项目，分别构建 main、preload 和 renderer。每次运行都有独立目录，构建命令返回 `build/run-*/build-out` 的绝对路径。宿主设置 `outDir: 'dist'` 时也会覆写。Linux 需要可用的 Bubblewrap 和挂载命名空间，macOS 使用系统 sandbox-exec，Windows 使用 Windows PowerShell 和限制写入的访问令牌。隔离初始化失败会返回错误，CLI 退出码为 1。可以在停止服务后清理影子工作区里的旧运行目录。

开发服务使用随机回环端口和 strictPort。HTTP 探针带有本次运行的标识，Electron 项目还会等待渲染窗口加载。日志保存最近的标准输出和标准错误，停止开发服务后仍可在同一守护进程中查询。停止 daemon 会同时停止它管理的开发服务。

## 2. MCP Server (`modules/toolchain/src/mcp/server.ts`)

通过 stdio 连接随包的 `dist/mcp/server.js --project <目录>`。可用工具取决于接入设置。

- **诊断与静态分析（5 个）**：`get_diagnostics`、`get_project_context`、`get_file_impact`、`check_ipc_bridge`、`get_daemon_status`
- **低 Token 读代码（2 个）**：`get_repo_map`、`read_code_skeleton`
- **工作区待办 CRUD（5 个）**：`list_todos`、`add_todo`、`update_todo`、`update_todo_status`、`delete_todo`
- **外部数据源与任务包（4 个）**：`list_sources`、`pull_source`、`report_back_source`、`get_task_packet`
- 锁与 Git 工具包括 `list_file_locks`、`release_file_lock`、`check_branch_overlaps`、`create_snapshot`、`generate_release_notes`。
- 引擎工具包括 `run_shadow_build`、`start_shadow_dev`、`get_runtime_logs`、`stop_shadow_dev`。

## 3. 已知边界与前提条件（实事求是）

- 桌面端发布包通过 `scripts/prepare-sidecars.mjs` + Tauri `externalBin/resources` 随包内置 `shadow-check`、`shadow-daemon`、`shadow-mcp` 与 `oxlint`/`@oxlint/migrate`（守护进程使用本机 Node 20+，编译 Rust 源码时还需 Rust 工具链）。
- TypeScript 7.1 热通道依赖宿主或全局可用 TS 7.1 与 `@vue/content-mapper`，缺失时自动回退至 `vue-tsc --watch`。
- `Windows-MCP` 依赖本机 `uvx`（Python `uv`），`Peekaboo` 依赖 macOS 辅助功能/录屏授权与 `npx`。
- 飞书/MasterGo/蓝湖等外部能力需安装对应外部插件并配置个人凭证，核心仓库不内置任何业务账号或硬编码接口。

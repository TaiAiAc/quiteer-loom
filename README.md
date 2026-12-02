# Quiteer Loom

Quiteer Loom 把本地项目的诊断、待办和工作区工具接给你已经在用的 AI 编程助手。你在桌面端选项目、登记飞书表格、看运行状态；Codex、Claude Code、Cursor 或 Antigravity 通过 MCP 和 `shadow-check` 读取同一个项目的数据。

例如，把一条带截图的 Bug 放进工作区待办，再对助手说「用 Loom 看看这个项目还有什么待办」。它可以读到任务和附件。改完 Vue 或 TypeScript 文件后，还能单独查询这次改动的诊断结果。

[下载桌面版](https://github.com/TaiAiAc/quiteer-loom/releases/latest) · [使用文档](https://taiaiac.github.io/quiteer-loom/) · [反馈问题](https://github.com/TaiAiAc/quiteer-loom/issues)

## 第一次使用

1. **安装桌面版。** 在 Releases 选择与你系统和架构匹配的安装包。macOS 选 Apple 芯片的 `aarch64.dmg` 或 Intel 的 `x64.dmg`，Windows x64 选安装程序 `.exe` 或 `.msi`，Linux x64 可选 `.AppImage`、`.deb` 或 `.rpm`。[macOS 首次打开说明](./apps/docs/guide/getting-started.md#macos-未签名应用首次打开)
2. **连接本地项目。** 在桌面选择项目根目录并连接，等工作台显示守护进程已连接。新增一条容易辨认的待办，例如「核对退款按钮文案」。
3. **接入助手并验证。** 在「接入 → 接入 AI 工具」选择你的客户端，按页面指引应用配置并重新加载客户端。在同一项目问「用 Loom 列出待办」。看到刚才的标题，就验证了从助手到该工作区的完整读取路径。[各客户端的接入方式](./apps/docs/guide/ai-agents.md)

## 日常怎么用

| 想做的事 | 从哪里开始 |
| --- | --- |
| 了解陌生仓库，评估修改范围 | 在项目根目录运行 `shadow-check context`。用 `shadow-check map --focus src` 找模块，用 `shadow-check impact <文件>` 查反向引用。 |
| 验证刚改的文件 | 运行 `shadow-check <文件> --fresh --strict`。桌面的诊断页可以查看引擎状态、文件和行号。 |
| 隔离构建、调试 Vite 项目 | 用 `shadow-check build` 构建，或用 `shadow-check dev start` 启动开发服务。通过 `dev logs` 看输出，`dev stop` 释放进程和端口。 |
| 把飞书表格交给助手 | 在「插件与任务包」绑定飞书并登记表格链接。用 `shadow-check sources` 查看别名，`shadow-check pull <别名>` 拉取记录，桌面可查看本次归档。[飞书与任务包工作流](./apps/docs/guide/harness-workflow.md) |
| 多个会话同时改一个仓库 | 接入文件锁 Hook，或用 `shadow-check overlaps` 查看 worktree 中重叠的改动。大改前可运行 `shadow-check snapshot before-refactor` 创建恢复点。 |

工作区按本地项目路径隔离。派生配置、任务包和构建产物保存在项目源码树之外。Git 快照使用仓库的独立引用 `refs/quiteer-snapshots/*`。AI 客户端的接入配置位于用户目录。[工作区与存储说明](./apps/docs/guide/architecture.md)

## 在终端使用

桌面安装包随附守护进程和 MCP 运行时。需要在任意终端运行 `shadow-check` 时，可使用下列脚本安装原生 CLI。

**macOS / Linux**

```sh
curl -fsSL https://raw.githubusercontent.com/TaiAiAc/quiteer-loom/main/scripts/install-cli.sh | bash
```

**Windows PowerShell**

```powershell
irm https://raw.githubusercontent.com/TaiAiAc/quiteer-loom/main/scripts/install-cli.ps1 | iex
```

重新打开终端，在已连接的项目根目录运行 `shadow-check status --strict` 查看守护进程与诊断引擎状态，运行 `shadow-check --help` 查看命令。

## 参与开发

准备 Node.js 22、Rust stable，以及当前系统的 [Tauri 2 构建依赖](https://v2.tauri.app/start/prerequisites/)。在仓库根目录运行：

```sh
npm ci
npm run build:ts
cargo build --release -p shadow-check
node scripts/prepare-sidecars.mjs --strict
npm run dev:desktop
```

工具链回归使用 `npm --workspace @shadow/module-toolchain test`，Rust 回归使用 `cargo test --workspace`。仅调整桌面布局时，可用 `npm run dev:ui` 在浏览器预览。需要实际 IPC、文件选择或守护进程时使用原生桌面。

[协作约定](./AGENTS.md) · [IPC 协议](./docs/protocol.md) · [插件 SDK](./docs/plugin-sdk.md) · [MIT 许可证](./LICENSE)

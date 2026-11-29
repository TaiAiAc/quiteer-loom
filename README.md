# Quiteer Loom — 模块化 AI 开发工作台（桌面端 + CLI Monorepo）

以 **AI 影子工具链守护进程** 为首个核心模块构建的**可扩展桌面端聚合工作台**（Tauri 2 + Vue 3，黑白灰 + 淡绿极简界面）与**毫秒级原生 Rust Hook CLI**，通过 **GitHub Releases** 一键分发。

## Monorepo 架构分层

```text
quiteer-loom/
├── .github/workflows/release.yml  # GitHub Releases 自动构建（macOS/Linux/Windows 桌面安装包 + CLI）
├── scripts/install-cli.{sh,ps1}   # 终端一行命令安装 shadow-check CLI
├── packages/protocol/             # @shadow/protocol：统一诊断、IPC NDJSON 与模块注册契约
├── modules/toolchain/             # @shadow/module-toolchain：首个标准模块（oxlint + TS 7.1/@vue/content-mapper + MCP）
├── crates/shadow-core/            # 零外部依赖 Rust 共享底座（SHA-256、JSON、影子工作区哈希、Unix Socket/Named Pipe IPC）
├── crates/shadow-check/           # 原生毫秒级 Rust Hook CLI（复用 shadow-core，冷启动 ~1–3ms）
└── apps/desktop/                  # Tauri 2 + Vue 3 桌面端聚合控制台（黑白灰+淡绿配色，内置「一键接入 AI 工具」面板）
```

## 零配置分发与发布（GitHub Releases）

1. 推送版本 Tag 即可自动触发跨平台构建并生成 Release 草稿：
   ```bash
   git tag v0.1.0 && git push origin v0.1.0
   ```
2. 终端用户安装方式：
   - **桌面端**：直接从 GitHub Releases 下载对应平台的 `.dmg` / `.msi` / `.AppImage` 安装打开。
   - **Rust `shadow-check` CLI（一行命令）**：
     ```bash
     # macOS / Linux
     SHADOW_REPO="your-org/quiteer-loom" curl -fsSL https://raw.githubusercontent.com/your-org/quiteer-loom/main/scripts/install-cli.sh | sh
     ```
   - **零配置接入 Claude Code / Cursor**：打开桌面端左侧「一键接入 AI 工具」，自动填充当前项目路径，一键复制粘贴即可完成 Hook 与 MCP 配置。

## 本地开发与联调

```bash
npm install
npm run build:all     # 编译 TS 模块 + Rust shadow-check CLI
npm run test:all      # 运行 TS 与 Rust 单元测试
npm run dev:ui        # 纯浏览器预览黑白灰+淡绿桌面端界面（内置演示数据）
npm run dev:desktop   # 启动完整 Tauri 2 原生桌面窗口
```

详细协议规范见 [`docs/protocol.md`](./docs/protocol.md)。

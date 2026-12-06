# AGENTS.md — Quiteer Loom 仓库协作红线

## 核心红线（开工前必读，一票否决）

- 保证相同输入与工程状态得到唯一结果。失败时返回非零退出码、结构化错误码和 `incomplete: true`。
- 只用标准 CLI / MCP / Hooks 接入，保持模型与 Harness 无关，禁止内置 AI 生成。
- 保持宿主仓库零侵入，将影子状态、索引与诊断隔离在宿主工作树之外。
- 保持 GUI 与 CLI 能力对等，让 Agent 可通过 CLI / MCP 完成每项核心操作。
- 保持内核极简，只收高频、通用、确定性能力，通过稳定契约接入外部资料源。
- 新需求、PR 或方案与任一红线冲突时，立即停止实现并向用户提出异议。完整定义以 [DESIGN.md](./DESIGN.md) 为准。

本文件仅用于约束维护 `TaiAiAc/quiteer-loom` 源码仓库本身的 AI Coding Agent（Codex / Claude Code / Antigravity / Cursor）。

## 1. 产品定位与架构铁律
- **适用工程**：面向 Electron / Tauri + Vue + TypeScript 项目，后台影子工具链同时服务桌面工作台与 Coding Harness。
- **100% 宿主仓库零侵入**：任何功能绝不得向用户业务仓库写入规则、配置、缓存、图片或额外 Git 提交。所有运行时数据必须隔离在 `~/.cache/shadow-toolchain/<project-hash>/`、`~/.config/quiteer-loom/`（密钥文件权限 `0600`）与独立引用 `refs/quiteer-snapshots/*`。
- **GUI 与 CLI 100% 功能对等**：桌面端给人用，Rust `shadow-check` 与 Node `shadow-daemon` CLI 给 Harness 用；新增桌面端管理能力时必须同步暴露对应 CLI 子命令或 MCP 工具。
- **禁止引入 Vitest**：TypeScript 测试统一使用 Node 内置测试运行器（`tsx --test`），Rust 测试统一使用 `cargo test`。

## 2. 仓库目录地图
- `crates/shadow-core/`：纯 Rust `std` 零外部依赖核心（NDJSON IPC、JSON 解析、工作区路径哈希）。
- `crates/shadow-check/`：纯 Rust 原生 CLI（诊断、`map`/`skim`、三段式 Hook `bootstrap`/`guard`/`--fresh`、v0.2.0 文件互斥锁、`admin_ops.rs` 全功能管理命令）。
- `packages/protocol/`：前后端与守护进程共享的 TypeScript IPC / MCP / 插件协议类型。
- `modules/toolchain/`：常驻后台守护进程（`shadow-daemon`）、Oxlint/TS 热通道引擎、MCP Server（`dist/mcp/server.js`）、跨会话文件锁与分支重叠雷达。
- `modules/plugins/feishu-tables/`：随包内置的飞书表格与 OAuth 扫码登录模块（`127.0.0.1:41928` 本地回调与自动续期）。
- `apps/desktop/`：Tauri 2（`src-tauri/`）+ Vue 3 + VeanUI（`@vean/ui`）桌面工作台。
- `apps/docs/`：VitePress 官方文档站。
- `scripts/`：`prepare-sidecars.mjs`（Tauri 资源与 Sidecar 打包）、`doctor.mjs`、`install-cli.sh` / `.ps1`。

## 3. 防回归禁区（改动前必核对）
- **禁止塞回默认假数据**：`apps/desktop/src/App.vue` 中 `projectRoot` 默认必须为空字符串，禁止恢复 `/path/to/your-vue-desktop-app`、示例工作区、假飞书链接或预置 `T-01` 待办。
- **路由与弹窗保护**：修改 `App.vue` 必须确认全部 `activeTab` 分支（`overview`、`cockpit`、`toolchain`、`workspaces`、`todos`、`plugins-hub`、`port-radar`、`skills-hub`、`git-safety`、`setup`）无错位；所有删除/移除/强杀/强制解锁操作必须走 `requestConfirm` 二次确认。
- **启动自检绝不造假**：`apps/desktop/src-tauri/src/setup_tools.rs` 中 `all_core_ok` 必须同时校验 `sidecar_ok && bundled_tc_ok && cache_ok && npx_ok`。
- **三端打包路径兼容**：修改 `daemon_manager.rs`、`setup_tools.rs` 或 `admin_ops.rs` 的资源寻址时，必须同时兼容 Windows（`resources/toolchain/...`）、macOS `.app`（`../Resources/...`）与 Linux AppImage/deb/rpm（`../lib/<entry>/...`）。
- **内置 MCP 防断链**：生成 AI 工具 MCP 配置时优先解析随包内置的 `node + dist/mcp/server.js` 绝对路径，找不到再回退 `shadow-mcp`。
- **界面审美与组件库约定**：桌面端统一使用 **VeanUI（`@vean/ui`）** 构建界面（`SConfigProvider`、`SAppShell`、`SButton`、`STag`、`SAlert`、`SEmpty`、`SSwitch`、`SInput`、`SSegment`、`SPopover`、`SThemeCustomizer`、`SAvatar` 等，禁止退回手写 `.btn` / `.pill` / `.tip-banner` / `.empty-hint`）；保持黑白灰多层次渐变 + 低饱和雾感淡绿主色（`#6f9e86` / 夜间 `#73a38b`），支持浅色/夜间模式切换，首页标题使用「工作台」。

## 4. 提交 PR 前必跑验证
```bash
npm run build:ts
npm --workspace @shadow/module-toolchain test
npm --workspace @shadow/desktop run build
cargo test --workspace
```
- 涉及 Sidecar / 守护进程 / 打包脚本改动时，额外验证：`node scripts/prepare-sidecars.mjs --strict`。
- 涉及 `.github/workflows/release.yml` 改动时，保持 `gh release upload` 显式携带 `--repo "${GITHUB_REPOSITORY}"`。

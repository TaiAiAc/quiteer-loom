# 架构与工作原理

## 1. 分层架构总览

Quiteer Loom 由四层组成，进程间通过本地 Unix Domain Socket（macOS/Linux）或 Named Pipe（Windows）收发 **NDJSON** 消息，桌面端与 CLI 共用 `crates/shadow-core` 保证路径哈希与 IPC 协议完全一致。

```text
┌──────────────────────────────────────────────────────────────────────┐
│  AI Harness 层：Codex / Antigravity / Claude Code / Cursor           │
│   ├─ PostToolUse Hook ──▶ shadow-check (纯 Rust, ~1-3ms)             │
│   └─ MCP stdio        ──▶ shadow-mcp   (Node MCP Server, 19 Tools)   │
└──────────────┬───────────────────────────────────┬───────────────────┘
               │ 本地零守护进程直接扫描 (map/skim)  │ NDJSON IPC (Unix Socket / Pipe)
               ▼                                   ▼
┌──────────────────────────────┐   ┌───────────────────────────────────┐
│  宿主仓库 (100% 只读)         │◀──│  Shadow Daemon (Node 常驻守护进程) │
│  package.json / tsconfig     │   │  ├─ OxlintEngine (快通道)          │
│  src/**/*.vue, .ts, .rs      │   │  ├─ TypecheckEngine (热通道)       │
│  .git/refs/quiteer-snapshots │   │  ├─ DiagnosticsStore + Formatter   │
└──────────────────────────────┘   │  ├─ TelemetryTracker (死循环检测)   │
                                   │  └─ Todos / Tasks / Sources / IPC  │
                                   └──────────────────┬────────────────┘
                                                      │ Tauri Commands (NDJSON)
                                                      ▼
                                   ┌───────────────────────────────────┐
                                   │  Tauri 2 + Vue 3 桌面工作台        │
                                   │  系统托盘 · 多窗口弹出/回归 · 驾驶舱 │
                                   └───────────────────────────────────┘
```

## 2. 双通道诊断与自动回退机制

对应源码：`modules/toolchain/src/engines/oxlint-engine.ts`、`typecheck-engine.ts`、`config/tsconfig-generator.ts`。

1. **快通道（Oxlint）**：启动时在影子目录调用 `@oxlint/migrate` 把宿主 ESLint 配置转为 `.oxlintrc.json`，收到变更文件列表后执行 `oxlint --format json`，毫秒级返回 lint 诊断。
2. **热通道（TypeScript 7.1 + `@vue/content-mapper` / 自动回退 `vue-tsc`）**：
   - `tsconfig-generator.ts` 解析宿主 `tsconfig.json`（支持 JSONC 注释与尾逗号），自动剥离 TS 7 已移除的 `baseUrl` 并重写 `paths`，在顶层注入 `contentMappers` 挂载 `@vue/content-mapper`。
   - 优先以 `--watch --runExternalCode` 拉起 TS 7.1 引擎；若宿主环境缺少 TS 7.1 或 `@vue/content-mapper`（或遇到 `TS18068`/`TS18075`），**自动无缝回退到 `vue-tsc --watch`**。
3. **宿主配置热重载**：守护进程监听宿主 `eslint`、`tsconfig` 与 `package.json` 变更，自动重新派生影子配置并热重启引擎。

## 3. 纯 Rust 低 Token 读目录与源码骨架

对应源码：`crates/shadow-check/src/repo_map.rs`（CLI 本地直出，不依赖守护进程）及 `modules/toolchain/src/tools/repo-map.ts`（MCP 镜像）。

- **`shadow-check map [--focus <dir>] [--budget <tokens>] [--depth <n>]`**：读取宿主 `.gitignore` 并跳过 `node_modules`/`dist`/`target` 等目录，提取 TS/JS/Vue/Rust 导出符号与 `ipcMain.handle` / `#[tauri::command]` 入口，按 `--focus` 加权排序并在 Token 预算内截断输出。
- **`shadow-check skim <file>`**：对 `.vue` 折叠 `<template>` 与 `<style>` 为行数摘要、仅保留 `<script>` 导入/类型/`defineProps`/`defineEmits` 与函数签名；对 `.ts`/`.rs` 剥离函数实现体并保留精确行号，让 Agent 先看骨架再读目标行段。

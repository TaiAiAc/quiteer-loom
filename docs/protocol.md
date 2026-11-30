# Shadow Toolchain Daemon 接口协议规范（v0.1）

## 1. 本地 IPC 协议（NDJSON over Unix Socket / Named Pipe）

- **端点路径**：
  - macOS / Linux：`~/.cache/shadow-toolchain/<project-hash>/daemon.sock`
  - Windows：`\\.\pipe\shadow-toolchain-<project-hash>`
- **帧格式**：每条消息为单行 UTF-8 JSON，以 `\n` 结尾（NDJSON）。

### 请求格式

```json
{"id":"550e8400-e29b-41d4-a716-446655440000","method":"get_diagnostics","params":{"files":["src/App.vue"],"maxItems":50}}
```

### 响应格式

```json
{"id":"550e8400-e29b-41d4-a716-446655440000","ok":true,"result":{"summary":{"totalFiles":1,"errorCount":1,"warningCount":0,"infoCount":0,"bySource":{"oxlint":0,"oxfmt":0,"ts7":1,"vue-tsc":0}},"diagnostics":[...],"compactText":"# src/App.vue (1E)\n12:5 [TS2322] Type 'string' is not assignable to type 'number'."}}
```

### 支持的方法列表

| Method | 参数 | 返回 | 阶段 |
| :--- | :--- | :--- | :--- |
| `health` | 无 | `DaemonHealthResult`（PID、引擎状态、诊断汇总） | Phase 1 |
| `get_diagnostics` | `{ files?, severities?, sources?, maxItems?, includeCompactText? }` | `GetDiagnosticsResult` | Phase 1 |
| `trigger_lint` | `{ files? }` | `{ scannedFiles, durationMs }` | Phase 1 |
| `shutdown` | 无 | `{ stopping: true }` | Phase 1 |
| `run_shadow_build` | `{ mode? }` | `{ outDir, logs, compactText }` | Phase 2 |
| `start_shadow_dev` / `stop_shadow_dev` | 无 | 开发服务状态与最近输出 | v0.2.0 |
| `get_runtime_logs` | `{ lines? }` | `{ state, url?, logs, compactText }` | Phase 3 |

## 2. 极简诊断输出格式（Token 压缩规范）

为最大化节省 AI Agent 上下文 Token，默认采用按文件分组的极简纯文本：

```text
# src/App.vue (1E 1W)
12:5 [TS2322] Type 'string' is not assignable to type 'number'.
18:10 [eslint/no-unused-vars] (warn) 'count' is declared but never used.
```

无任何报错时固定返回单行：

```text
OK: 0 diagnostics
```

## 3. MCP Server 工具集（Stdio）

基于 [`@modelcontextprotocol/sdk`](https://ts.sdk.modelcontextprotocol.io/server.html) 暴露：

1. `get_diagnostics(files?, severities?, sources?, maxItems?, refreshLint?)`
2. `get_daemon_status()`
3. `run_shadow_build(mode?)`
4. `get_runtime_logs(lines?)`

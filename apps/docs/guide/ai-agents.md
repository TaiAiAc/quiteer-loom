# 4 端接入、集成开关与外部插件

## 1. 支持的 4 端配置路径（全部写入用户全局目录，0 污染宿主仓库）

| AI 工具 | 全局配置路径 | 接入形态 |
| :--- | :--- | :--- |
| **OpenAI Codex** | `~/.codex/config.toml`、`~/.codex/hooks.json` | TOML MCP Server + `apply_patch` PostToolUse Hook |
| **Google Antigravity** | `~/.gemini/config/mcp_config.json`、`~/.gemini/config/hooks.json` | JSON MCP Server + Hook |
| **Claude Code** | `~/.claude/settings.json` | JSON MCP Server + `Edit|Write|MultiEdit` PostToolUse Hook |
| **Cursor** | `~/.cursor/mcp.json` | JSON MCP Server |

## 启动时自动接入

桌面启动后会为本机已初始化的 Claude Code、Codex、Cursor、Antigravity 和 DeepSeek Harness 配置 Loom MCP，并为支持的客户端配置 Hooks。在「接入 → 接入 AI 工具」可关闭或开启自动接入，也可在首次打开新客户端后点「重新检测」。当前项目用于选择影子工作区，完成选择前 Loom 不提供项目工具。

开关状态会在重启后保留。关闭后，已连接的自动接入会话立即停止受理新的调用。重新开启时，支持 MCP 工具清单更新的客户端可在同一项目继续使用；缓存客户端配置的工具可能需要重载。切换到另一项目后请新开或重连会话，防止旧会话误操作新项目。Codex 等客户端首次使用非托管 Hook 时可能要求信任。

个人手动接入与名称冲突会在界面列出，开关只管理 Loom 自动写入的条目。外部 MCP 和第三方 Skill 可在各客户端的手动接入区按需安装。CLI 提供同一组操作：`shadow-check harness status`、`shadow-check harness sync --project <目录>`、`shadow-check harness off` 和 `shadow-check harness on`。

## 2. 10 项集成能力开关（默认全部开启，可按需自由关闭）

在「一键接入 AI 工具」中关闭任意内置能力，生成配置会自动给 `shadow-mcp` 附带 `--disable=<列表>`；关闭外部 MCP/Skill 则直接从配置中移除：

1. **影子实时诊断**（核心：`oxlint` + TS 7.1 / `vue-tsc`）
2. **Rust 读目录与骨架**（`shadow-check map` / `skim`）
3. **IPC 桥与影响面分析**（`check_ipc_bridge` / `get_file_impact`）
4. **工作区待办队列**（富文本/贴图待办 + 0 报错提醒）
5. **零侵入 Git 快照**（`refs/quiteer-snapshots/*`）
6. **外部插件与任务包**（插件发现与版本归档）
7. **Chrome DevTools MCP**（`npx -y chrome-devtools-mcp@latest`）
8. **Modern Web Guidance**（`npx skills add GoogleChrome/modern-web-guidance -g -y`）
9. **Windows 桌面操控（Windows-MCP）**（`uvx windows-mcp serve`，基于 Windows UIA 无障碍树）
10. **macOS 桌面操控（Peekaboo）**（`npx -y @steipete/peekaboo mcp`，24 个原生 macOS 无障碍与截图工具）

## 3. 外部插件目录规范

- 插件存放路径：`~/.config/quiteer-loom/plugins/<plugin-id>/`
- 密钥隔离路径：`~/.config/quiteer-loom/secrets/`（`0600`）
- 每个插件提供 `manifest.json`（声明 `id`、`entry`、`commands.pull`、`commands.reportBack` 等），由守护进程按需拉起执行。随仓附带的独立插件 `quiteer-plugin-feishu-tables` 已完整实现飞书多维表格/电子表格拉取、去重归档与状态回填。

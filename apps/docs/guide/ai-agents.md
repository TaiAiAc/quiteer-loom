# AI 工具接入、集成开关与外部插件

## 1. 支持的 AI 工具与配置路径

| AI 工具 | 配置路径 | 接入形态 |
| :--- | :--- | :--- |
| **OpenAI Codex** | `~/.codex/config.toml`、`~/.codex/hooks.json` | TOML MCP Server + `apply_patch` PostToolUse Hook |
| **Google Antigravity** | `~/.gemini/config/mcp_config.json`、`~/.gemini/config/hooks.json` | JSON MCP Server + Hook |
| **Claude Code** | `~/.claude/settings.json` | JSON MCP Server + `Edit|Write|MultiEdit` PostToolUse Hook |
| **Cursor** | `~/.cursor/mcp.json` | JSON MCP Server |
| **DeepSeek Harness** | 项目影子目录中的 `config/deepseek-harness.cordis.yml` | DSH 的 Cordis patch，通过 stdio 加载 Loom MCP |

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

## DeepSeek Harness（DSH）

在 Loom 桌面连接项目，打开「一键接入 AI 工具 → DeepSeek Harness」，点击「生成 DSH 启动配置」。可按需关闭仓库地图或工作区待办工具。在该项目的终端运行复制的命令。已经在运行的 DSH 需要使用新命令重新启动。首次使用也可以将命令开头的 `dsh` 换成 `npx @deepseek-ai/dsh`。

CLI 提供相同入口。在项目根目录执行以下命令，然后运行输出中的 `dsh web --patch …`。

```sh
shadow-check bootstrap --strict
shadow-check setup deepseek
```

例如，在 DSH 中说「用 Loom 查当前项目的待办」。工具名是 `mcp__loom__list_todos`。每个项目有独立的 Cordis patch，保存在 Loom 影子目录中；切换项目时使用对应的启动命令。模型账号和 API Key 由 DSH 管理。接入使用官方 stdio MCP 插件，可沿用 DSH 已配置的模型与权限。

[DeepSeek Harness 官方 MCP 接入说明](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/guide/mcp-memory.md)

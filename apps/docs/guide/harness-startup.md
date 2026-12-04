# 启动时自动接入

桌面启动后会为本机已初始化的 Claude Code、Codex、Cursor、Antigravity 和 DeepSeek Harness 配置 Loom MCP，并为支持的客户端配置 Hooks。在「接入 → 接入 AI 工具」可关闭或开启自动接入，也可在首次打开新客户端后点「重新检测」。当前项目用于选择影子工作区，完成选择前 Loom 不提供项目工具。

开关状态会在重启后保留。关闭后，已连接的自动接入会话立即停止受理新的调用。重新开启时，支持 MCP 工具清单更新的客户端可在同一项目继续使用；缓存客户端配置的工具可能需要重载。切换到另一项目后请新开或重连会话，防止旧会话误操作新项目。Codex 等客户端首次使用非托管 Hook 时可能要求信任。

个人手动接入与名称冲突会在界面列出，开关只管理 Loom 自动写入的条目。外部 MCP 和第三方 Skill 可在各客户端的手动接入区按需安装。CLI 提供同一组操作：`shadow-check harness status`、`shadow-check harness sync --project <目录>`、`shadow-check harness off` 和 `shadow-check harness on`。

### 验证桌面和浏览器工具

运行 `shadow-daemon external-mcp` 可以查看当前系统检测到的启动命令。Windows 优先使用已安装的 `windows-mcp.exe`，也支持通过 `uvx.exe` 启动。接入后在客户端请求一次 `Snapshot`，确认返回当前窗口。Chrome DevTools 可通过 `list_pages` 验证。Peekaboo 适用于 macOS。

DSH 桌面版若使用 `dsh-windows-mcp` 插件，请在 DSH 的桌面设置中安装其依赖并打开 Computer Use，再调用 `windows_mcp_doctor` 查看已注册工具数。桌面版使用自己的 profile，`dsh web --dump-config` 展示的是 web profile 的配置。

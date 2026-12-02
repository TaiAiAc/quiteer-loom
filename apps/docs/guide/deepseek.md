# DeepSeek Harness（DSH）

在 Loom 桌面连接项目，打开「一键接入 AI 工具 → DeepSeek Harness」，点击「生成 DSH 启动配置」。可按需关闭仓库地图或工作区待办工具。在该项目的终端运行复制的命令。已经在运行的 DSH 需要使用新命令重新启动。首次使用也可以将命令开头的 `dsh` 换成 `npx @deepseek-ai/dsh`。

CLI 提供相同入口。在项目根目录执行以下命令，然后运行输出中的 `dsh web --patch …`。

```sh
shadow-check bootstrap --strict
shadow-check setup deepseek
```

例如，在 DSH 中说「用 Loom 查当前项目的待办」。工具名是 `mcp__loom__list_todos`。每个项目有独立的 Cordis patch，保存在 Loom 影子目录中；切换项目时使用对应的启动命令。模型账号和 API Key 由 DSH 管理。接入使用官方 stdio MCP 插件，可沿用 DSH 已配置的模型与权限。

[DeepSeek Harness 官方 MCP 接入说明](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/guide/mcp-memory.md)

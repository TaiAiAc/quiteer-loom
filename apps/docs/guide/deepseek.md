# DeepSeek Harness（DSH）

在 Loom 桌面连接项目，打开「接入 → 接入 AI 工具 → DeepSeek Harness」。这里与其他 AI 工具共用 9 项接入开关。六项 Loom 核心开关控制生成的工具配置。Chrome DevTools 和对应平台的原生操控 MCP 会在 Loom 找到启动程序时写入 DSH web 配置，Modern Web Guidance 开关控制是否显示安装命令。

选择能力后，点击「生成 DSH 启动配置」，在项目终端运行复制的命令。已经在运行的 DSH 需要使用新命令重新启动。首次使用也可以将命令开头的 `dsh` 换成 `npx @deepseek-ai/dsh`。

CLI 提供相同入口。在项目根目录执行以下命令，然后运行输出中的 `dsh web --patch …`。

```sh
shadow-check bootstrap --strict
shadow-check setup deepseek
```

在 CLI 中可用 `--disable=diagnostics,repo-map` 关闭 Loom 核心能力，或用 `shadow-daemon setup deepseek --external-mcp=chrome-devtools` 选择已安装的附加 MCP。

例如，在 DSH 中说「用 Loom 查当前项目的待办」。工具名是 `mcp__loom__list_todos`。每个项目有独立的 Cordis patch，保存在 Loom 影子目录中；切换项目时使用对应的启动命令。模型账号和 API Key 由 DSH 管理。接入使用官方 stdio MCP 插件，可沿用 DSH 已配置的模型与权限。

[DeepSeek Harness 官方 MCP 接入说明](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/guide/mcp-memory.md)

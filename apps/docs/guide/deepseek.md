# DeepSeek Harness（DSH）

使用 DSH web 时，可以让 Loom 自动提供当前活动工作区，也可以指定一个仓库启动。需要同时处理多个项目或固定工作树时，为每个项目生成独立启动命令。

| 接入方式 | 配置位置 | 如何选项目 |
| --- | --- | --- |
| [自动接入](/guide/harness-startup) | `DSH_HOME/cordis.patch.yml`，默认 `~/.dsh/cordis.patch.yml` | 连接 Loom 的当前工作区，切换项目后重连 |
| 项目启动配置 | 项目影子目录下的 `config/deepseek-harness.cordis.yml` | 使用该项目自己的 `dsh web --patch …` 命令启动 |

## 生成项目启动命令

先确认 `dsh` 已安装，项目终端能找到该可执行文件。Loom 使用 DSH 提供的 stdio MCP 客户端，模型账号、API Key 与权限由 DSH 管理。

在桌面工作台选择目标仓库，确认「插件 → AI 接入」已启用，并在插件配置中检查「允许生成 DeepSeek 项目启动配置」。进入顶栏「AI 接入 → MCP 端点 → DeepSeek Harness」，核对项目目录，点击「生成 DSH 启动配置」和「复制启动命令」。首次验证只需 Loom 核心能力，可关闭尚未配置的外部 MCP 选项。

也可以在项目根目录执行以下命令。`plugin config get` 返回的 `result.values.deepseekProjectOverlay` 控制能否生成项目配置，默认开启。

```sh
shadow-check bootstrap --project . --strict
shadow-check status --project . --json
shadow-check plugin config get ai-harness --project . --json
shadow-check setup deepseek --project . --json
```

确认 `status` 的 `result.projectRoot` 和最后一条命令的 `projectRoot` 都是目标仓库。最后一条命令返回 `written` 和 `launchCommand`，在项目终端原样运行 `launchCommand` 的值，保留路径的引号。**生成配置不会启动或重载 DSH。** 如果 DSH 已在运行，使用新命令重启对应会话。

## 启动后如何核对

1. 在 DSH 中请求 `mcp__loom__get_daemon_status`，核对 `projectRoot` 与 CLI 一致。客户端若省略前缀，查找 `loom` 服务里的 `get_daemon_status`。
2. 连接确认后，调用 `mcp__loom__list_todos`，用 `shadow-check todo --project . --strict --json` 对照。详见[待办验收](/guide/ai-agents#完成第一轮验收)。
3. 换仓库时在新目录重新生成命令，确认启动配置路径也已切换。切换桌面工作区不会重写已运行会话的项目路径。

## 两种配置同时存在时

项目启动配置会插入 `quiteer-loom-project`，在本次进程中停用自动接入的 `quiteer-loom` 提供者，避免两个入口争用 `loom` 服务名。用户目录中的自动配置仍保留。项目配置默认在 `~/.cache/shadow-toolchain/<project-hash>/config/` 下，自定义缓存目录时以 `written` 为准。重新生成时仅在内容变化时替换文件，并备份原文件。

工作区停用了 `ai-harness`，或 `deepseekProjectOverlay` 已关闭时，先核对该工作区的设置。关闭生成选项不删除已有项目文件。若配置生成成功但工具缺失，检查 DSH web 实际使用的启动命令和工具列表。DSH 桌面版的 Computer Use 由其自身设置管理，web 会话的验证结果只适用于该会话。

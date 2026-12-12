# AI 接入管理 {#启动时自动接入}

`ai-harness` 管理本机 AI 客户端的 MCP 服务和 Hooks。先区分两个开关。**工作区插件**决定这个项目是否允许 Loom 管理接入，**启动时自动接入 Harness**决定当前用户是否启用自动同步。两者都开启并选定项目后，受管会话才会提供项目工具。

## 连接一个工作区

1. 在目标仓库打开「插件」，搜索「AI 接入」并确认启用。进入顶栏「AI 接入」，也可从「更多」找到它。
2. 查看「AI 客户端」卡片。尚未检测到客户端时，先启动一次客户端，再回到 Loom 点「重新检测」。该操作会触发同步。
3. 开启「启动时自动接入 Harness」，点「一键同步全部」。查看同步报告中的客户端和具体文件，再重连 MCP。新增或切换仓库后，在新仓库打开会话并[验证 daemon 与项目路径](/guide/ai-agents#完成第一轮验收)。

终端可从以下两条查询开始。`plugin list` 返回本项目各插件的 `manifest.id` 和 `enabled`。`harness status` 返回当前用户保存的 `enabled`、`project`、`agents` 和能力设置。

```sh
shadow-check plugin list --project . --json
shadow-check harness status
```

| 操作 | 终端命令 | 影响 |
| --- | --- | --- |
| 允许当前工作区管理接入 | `shadow-check plugin enable ai-harness --project . --json` | 启用项目插件，已有托管记录时尝试同步 |
| 打开自动接入并指定项目 | `shadow-check harness on --project .` | 更改用户级开关和活动项目，更新已初始化的客户端 |
| 刷新接入配置 | `shadow-check harness sync --project .` | 按现有开关重新同步，关闭时不会自动打开 |
| 逐个核实客户端 | `shadow-check plugin doctor ai-harness --project . --json` | 检查配置、托管记录和项目是否相符，查看 `result.checks` |
| 关闭用户级自动接入 | `shadow-check harness off` | 停止受管会话的新调用，尝试回收自动配置 |
| 只停用当前项目的接入插件 | `shadow-check plugin disable ai-harness --project . --json` | 关闭该项目的接入能力，触发适用的配置回收 |

只执行符合目标的操作。`harness` 命令在本机管理配置，不要求项目 daemon 已在线。`plugin` 管理命令会尝试连接或启动项目 daemon。**成功写入客户端配置后，仍需单独验证 daemon。**

## 客户端与配置位置

桌面「AI 客户端」列出四种客户端。DeepSeek Harness 的项目启动入口在「MCP 端点」。下表描述自动接入写入的文件，`~` 表示当前用户主目录。

| 客户端 | 受管配置 | 客户端差异 |
| --- | --- | --- |
| Codex | `~/.codex/config.toml`、`~/.codex/hooks.json`，可用 `CODEX_HOME` 改目录 | MCP 使用 TOML 托管段。会话启动、提交提问、编辑前后均有 Hook，编辑匹配 `apply_patch` |
| Claude Code | `~/.claude.json`、`~/.claude/settings.json`，设置 `CLAUDE_CONFIG_DIR` 后两份文件都在指定目录 | MCP 与 Hooks 分开写入。支持提交提问以及 `Edit`、`Write`、`MultiEdit` 等事件 |
| Cursor | `~/.cursor/mcp.json` | 自动同步只登记 MCP。显式执行 `shadow-check setup cursor` 还会写 `~/.cursor/hooks.json` |
| Antigravity | `~/.gemini/config/mcp_config.json`、`~/.gemini/config/hooks.json` | 含启动和编辑前后 Hooks，覆盖 `replace_file_content`、`write_to_file` 等名称。查询登记链接时显式调用 `pull_source` |
| DeepSeek Harness | `~/.dsh/cordis.patch.yml`，可用 `DSH_HOME` 改目录 | 通过 Cordis 提供 `loom` MCP，无上述编辑 Hooks。固定项目可用 [DSH 项目配置](/guide/deepseek) |

Hooks 是否真正运行还取决于客户端的事件支持与信任设置。`SessionStart`、`PreToolUse`、`PostToolUse` 对应的动作见[事件对照](/guide/ai-agents#hooks-在哪一步工作)。

## 谁可以改客户端配置

其他插件声明需要提供的 MCP 或 Skill，由 `ai-harness` 统一写入客户端。核心服务通常叫 `shadow-toolchain`，DeepSeek 中叫 `loom`。声明独立 MCP 的插件使用 `loom-<插件 ID>`，例如 `loom-context7`。Skill 贡献通过 MCP 的 prompts 列表提供，是否显示取决于客户端。

- **自动接入**会保留个人条目。已有同名配置、手工改过的托管段或指向符号链接的目标会报告冲突或跳过写入。先核实文件和归属，再选择保留个人配置或恢复托管。不要通过删除整个配置文件来消除冲突。
- **手动接入**适用于明确指定项目和客户端。`shadow-check setup <客户端> --project . --no-rules` 仍会写入 MCP 与相应 Hooks。已有文件发生变化时会生成同目录备份。手动生成 Cursor、Antigravity 配置前尤其要核对内容，这两个目标可能整份替换。去掉 `--no-rules` 还可能写入用户级规则。
- **停用与回收**按归属处理。停用贡献插件时回收它的托管入口和 Skill，保留其他插件与个人配置。关闭自动接入不会代替手动卸载，已手动配置的核心服务、独立项目启动文件和第三方工具需分别检查。

本机 `~/.config/quiteer-loom/harness/state.json` 保存自动接入状态，`managed-files.json` 记录受管文件、条目归属和未完成的写入。自动同步和手动发布共用写入锁，通过同目录临时文件逐个替换目标。下一次同步会核对中断记录。多个客户端文件可能只更新了一部分，应分别检查结果。

## 同步失败后先查两个状态

启用或停用插件时，Loom 先改变工作区状态，再同步客户端。**命令返回失败时，工作区可能已经更新。** 例如，停用一个插件后收到以下返回片段。

```json
{
  "ok": false,
  "code": "PLUGIN_CONFIG_INVALID",
  "incomplete": true,
  "toggle": {
    "workspaceUpdated": true,
    "enabled": false,
    "harnessSync": "failed"
  }
}
```

| `toggle.harnessSync` | 应该核对什么 |
| --- | --- |
| `not_started` | `workspaceUpdated` 为 `false`。检查错误码和 `enabled`，为 `null` 时状态未能读取，重新查询工作区 |
| `not_required` | 工作区已更新，本次无需同步客户端。首次接入请单独执行同步 |
| `completed` | 工作区与配置同步步骤已完成。客户端可能仍需重新加载 |
| `failed` | 工作区已更新，客户端同步失败。按下列步骤检查，避免反复切换插件 |

1. **读回工作区。** 运行 `shadow-check plugin list --project . --json`，按插件 ID 找到 `enabled`。如果收到 `PLUGIN_CONFLICT`，先看 `conflicts` 中会受影响的插件。详情见[插件恢复](/guide/plugin-recovery)。
2. **读回客户端。** 运行 `shadow-check harness status` 核对用户级开关和活动项目，再运行 `shadow-check plugin doctor ai-harness --project . --json` 查看各客户端检查结果。`status` 只报告保存状态，不能证明当前文件都已匹配。
3. **解决冲突后再同步。** 对照首次失败的文件路径和错误信息检查权限、格式、同名个人配置。若目标是继续接入且两个开关已开启，点「AI 接入 → 一键同步全部」，或执行 `shadow-check harness sync --project .`。检查这次报告的 `errors` 数组，即使命令退出码为 0 也要核对。若目标是关闭自动接入，修复后再次执行 `shadow-check harness off`，核对已回收的条目。

## Harness 每次读取登记链接

Codex 与 Claude Code 在启用相应 Hook 后，`UserPromptSubmit` 会将命中的提问交给 `source-prompt`。例如先问「查询订单接口文档」，再在同一工作区、同一会话问「再查一次」。其他客户端或未命中 Hook 时，让 Agent 先用 `list_sources` 找别名，再用 `pull_source` 传入别名和本次原始问题。

| 目标 | 读取方式 |
| --- | --- |
| 只看已登记的来源 | `shadow-check sources --project . --strict` 或不带参数的 `shadow-check task`。MCP 的 `list_sources` 在部分离线情形仍能列本地登记信息 |
| 读取接口、场景或飞书资料 | `shadow-check pull <别名>`、`shadow-check task <任务 ID 或别名>`、`pull_source`、`get_task_packet` 都按来源策略读取。`get_task_packet` 的旧参数 `version` 不再选择历史版本 |
| 查看蓝湖原型 | 普通问题读取带时间的本地快照。需要访问远端时明确提出拉取或刷新，CLI 使用 `shadow-check pull <别名> --fresh` |
| 总结飞书内容 | 在支持 MCP 提示词的客户端调用 `summarize_feishu_table`，按本次读取结果总结 |

检查本次返回的来源别名、读取时间或快照时间。授权失效、未找到登记链接或读取失败时，报告原因，不能用历史包冒充本轮数据。历史版本仅供查档。登记方法见[接口与场景文档](/guide/source-setup)。

外部拉取插件收到环境变量 `QUITEER_PULL_REQUEST_ID` 时，需要重新读取远端并发布新版本。标准输出只写一个 JSON 对象，`requestId` 匹配本次请求，`taskId` 匹配目标，`version` 是大于原版本的安全整数。日志写入标准错误。回执无效或找不到对应任务包时，Loom 会提示无法核实本次读取。

## 验证桌面和浏览器工具

外部 MCP 由本机另外安装。若已安装 `shadow-daemon` 命令，可运行 `shadow-daemon external-mcp` 查看当前环境检测到的启动程序。只对已安装且已授权的工具做验证，在客户端检查该服务的工具列表。Windows 原生操控、macOS 的 Peekaboo 或浏览器调试工具的可用性，与 Loom 项目 daemon 的在线状态分别验证。

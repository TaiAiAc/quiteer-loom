# 让 Agent 读到刚创建的待办

用自己能核对的记录验证接入。例如在临时项目中添加「验收登录页」，记住编号，再让 AI 工具从 Loom 读回来。这样能分别验证客户端登记、MCP 启动以及项目绑定三件事。

## 选择客户端和项目

先在桌面工作台连接目标项目，打开「接入 → AI 工具」，选自己正在使用的客户端，查看生成的命令和项目路径。手动接入支持 Codex、Claude Code、Cursor 和 Antigravity 的接入配置。已经维护个人配置的用户可以复制 Loom 对应的段落，合入客户端已有设置。

用 CLI 生成整份配置时，一次只选一个客户端。下面的例子会改动当前用户的 Codex 配置；已有文件会在覆盖前生成同目录备份。`--no-rules` 跳过规则文件同步。

```sh
shadow-check setup codex --project . --no-rules
```

| 客户端 | 手动 setup 写入位置 | 验证位置 |
| --- | --- | --- |
| Codex | `CODEX_HOME` 下的 `config.toml` 和 `hooks.json`，默认目录为 `~/.codex` | 新开会话，在 MCP 列表中检查 `shadow-toolchain` |
| Claude Code | `~/.claude.json` 和 `~/.claude/settings.json` | 运行 `claude mcp get shadow-toolchain` 核对用户级登记。设置 `CLAUDE_CONFIG_DIR` 时，两份文件均在指定目录 |
| Cursor | `~/.cursor/mcp.json` 和 `hooks.json` | 在 MCP 设置中刷新，检查 Loom 工具是否可用 |
| Antigravity | `~/.gemini/config/mcp_config.json` 和 `hooks.json` | 重载客户端后查看 MCP 工具及其项目路径 |

### 升级已有的手动接入

安装脚本默认只更新 CLI 和随包运行时。客户端配置里保存的 MCP 脚本绝对路径可能仍指向旧版。请先检查并备份自定义设置，在对应项目根目录对需要迁移的客户端重新执行上面的 `setup` 命令。重启客户端或重新连接 MCP，核对配置里的脚本路径及项目目录。

## 完成第一轮验收

1. 在刚登记的项目里开一个新 Agent 会话。输入：「请调用 Loom 的 `list_todos`，告诉我哪一条的标题是『验收登录页』，带上编号。」
2. 展开工具调用记录，核对返回的编号和标题。再在终端运行 `shadow-check todo --strict --project .` 作对照。切换到其他项目时先核对生成参数中的 `--project`。
3. 确认两边一致后，可以让 Agent 把这条临时待办标为完成，再从桌面刷新。「已完成」应出现在同一个项目的同一个编号上。

**工具出现但调用超时**时，先做本机健康检查。**能读到待办但内容不对**时，先核对项目路径。两种情况的调查方向不同。[按症状排错](./troubleshooting)

反重力的统计可在「托管驾驶舱 → 实时调用轨迹」复核。更新 Loom 后重连 MCP，让反重力调用一次 `list_todos`，核对最新一行的来源为「反重力」。旧记录中的 `unknown` 表示当时没有记录可确认的来源。

## Hooks 在哪一步工作

`SessionStart` 对应 `bootstrap`，负责探测或启动 daemon 并提供简短上下文。写入前的 `guard` 检查目标路径是否被另一会话占用；写入后可用 `--fresh` 检查受影响文件。Hook 能否执行还取决于客户端支持的事件、匹配的工具名和本机信任设置。MCP 独立于这些事件，可以从会话中显式调用。

[CLI 配置生成实现](https://github.com/TaiAiAc/quiteer-loom/blob/main/crates/shadow-check/src/admin_ops.rs) · [自动接入和 DeepSeek](../reference/preview)

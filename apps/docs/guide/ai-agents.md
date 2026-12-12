# 让 Agent 读到刚创建的待办

用一条刚创建的练习待办，验证 Agent 是否连接到了你正在看的仓库。整个过程只需要读写 Loom 工作区待办，无需修改项目源文件。

::: warning 先验连接，再查待办
`list_todos` 在守护进程（daemon）调用失败时可以回读磁盘。即使读到了熟悉的标题，也可能是另一个项目的旧记录。**只有 CLI 和 Agent 都确认在线，且项目根目录一致，才继续核对待办。**
:::

## 选择客户端和项目

1. 在桌面工作台选择工作区。一个工作区有多个仓库时，再选择目标仓库，点「连接」。
2. 打开「插件」，搜索「AI 接入」（`ai-harness`），确认已启用。进入顶栏「AI 接入」，入口收起时从「更多」进入。
3. 在「AI 客户端」查看检测结果。首次使用可先打开一次客户端，开启「启动时自动接入 Harness」，再点「一键同步全部」。这会更新本机已初始化客户端的用户配置。检查同步提示后，重连 MCP 或在目标仓库新开会话。

只用终端时，在目标仓库根目录执行以下命令。第一条检查工作区插件，后两条检查用户级自动接入与当前客户端。需要启用插件或更改自动接入时，按 [AI 接入管理](/guide/harness-startup) 操作。

```sh
shadow-check plugin list --project . --json
shadow-check harness status
shadow-check plugin doctor ai-harness --project . --json
```

### 升级已有的手动接入

手动接入把项目路径写进客户端配置。升级后若仍调用旧脚本，先核对客户端中的 `shadow-toolchain` 启动路径、`--project` 与个人配置，备份后再更新。下面的命令**会写入用户级 Codex 配置及 Hooks**，`--no-rules` 仅跳过规则文件。已由自动接入管理的条目请用「一键同步全部」。

```sh
shadow-check setup codex --project . --no-rules
```

其他客户端的配置位置与差异见 [客户端对照](/guide/harness-startup#客户端与配置位置)。DeepSeek 用户可直接使用 [DSH 项目启动配置](/guide/deepseek)。

## 完成第一轮验收

**第一步，在终端核对项目。** 在目标仓库运行以下命令，确认返回 `ok: true`，且 `result.projectRoot` 指向预期的工作树。记下 `result.projectHash` 和 `result.pid`。

```sh
shadow-check status --project . --json
```

若返回 `OFFLINE`，执行 `shadow-check bootstrap --project . --strict`，再查一次 `status`。启动输出中的待办摘要不能替代这次检查。错误仍在时先[排查连接](/guide/troubleshooting)。

**第二步，在 Agent 会话核对同一个 daemon。** 先只发送这句请求，展开 MCP 调用结果。

> 调用 get_daemon_status，返回 projectRoot、projectHash 和 pid。调用失败时报告原始错误，先不要读待办。

将三项与终端结果对照。路径或哈希不一致时，检查当前仓库和 MCP 配置，切换项目后重连。若只有 PID 变化，可能刚刚重启了 daemon，重新核对两端。

**第三步，创建一条容易辨认的记录。** 换成自己本次专用的标题，在同一终端执行一次。

```sh
shadow-check todo add "验收登录页-本轮接入" --project . --json
```

记下返回的待办编号。出现 `TODO_WRITE_UNCONFIRMED` 表示写入结果待核实，先恢复连接并查列表，避免重复添加。

**第四步，交叉核对。** 请 Agent 执行下面的只读请求，然后在同一仓库用 CLI 对照编号、标题和状态。

> 调用 list_todos，使用 status 为 all、includeDetails 为 true。查找「验收登录页-本轮接入」，返回原始编号、标题和状态。

```sh
shadow-check todo --project . --strict --json
```

两端记录一致后，若需要验证写入，可让 Agent 仅对这条练习记录调用 `update_todo_status`，将状态设为 `done`，再运行上面的 CLI 查询。若两个工具调用之间发生断线，先重新完成前两步。

## Hooks 在哪一步工作

| 事件 | Loom 执行的操作 |
| --- | --- |
| `SessionStart` | `bootstrap` 探测或启动 daemon，读取已登记的来源和待办摘要 |
| `UserPromptSubmit` | `source-prompt` 读取匹配的登记链接，适用于 Codex 和 Claude Code |
| `PreToolUse` | `guard` 对匹配的写入检查文件租约，发现冲突时阻止编辑 |
| `PostToolUse` | `--fresh` 对匹配的编辑请求增量诊断 |

实际触发取决于客户端支持的事件、工具名和信任设置。MCP 可以独立调用。需要验收代码时，请按[诊断状态](/guide/state-machines)检查结果。需要确认本次问答读到的来源时，见[登记链接读取规则](/guide/harness-startup#harness-每次读取登记链接)。

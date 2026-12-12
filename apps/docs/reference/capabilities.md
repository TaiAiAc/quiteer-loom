# CLI 与 MCP 对照

以下命令面向 v0.3.8。示例中的 `.` 表示终端当前目录；在多个 worktree 间工作时，尽量显式传 `--project`。有些操作完全可以本地完成，有些需要当前项目的 daemon 在线。使用 `shadow-check --help` 可查看本机二进制提供的语法。

## 按意图查命令

| 我想做什么 | CLI 示例 | Agent 可调用的 MCP 工具 |
| --- | --- | --- |
| 找出技术栈和路径别名 | `shadow-check context --project .` | `get_project_context` |
| 快速浏览一块代码 | `shadow-check map --focus src --budget 1200`，再用 `shadow-check skim src/app.ts` | `get_repo_map`、`read_code_skeleton` |
| 看谁依赖一个文件 | `shadow-check impact src/app.ts --project .` | `get_file_impact` |
| 对照前端调用和后端处理器 | `shadow-check ipc-check --project .` | `check_ipc_bridge` |
| 查一轮诊断 | `shadow-check src/app.ts --fresh --strict --json` | `get_diagnostics`，可设文件和过滤条件。严格验收的退出码见 CLI |
| 查看引擎健康和记录 | `shadow-check status --project .`，`shadow-check telemetry --json` | `get_daemon_status`；调用轨迹见桌面托管驾驶舱 |
| 查看、新增或完成待办 | `shadow-check todo`、`shadow-check todo add "核对标题"`、`shadow-check todo done T-01` | `list_todos`、`add_todo`、`update_todo_status`。编辑或删除用 `update_todo`、`delete_todo` |
| 找来源、拉取、读已有任务包 | `shadow-check sources`、`shadow-check pull <别名>`、`shadow-check task <ID>` | `list_sources`、`pull_source`、`get_task_packet` |
| 管理任务包归档版本或回填资料源 | — | `manage_task_version`、`report_back_source` |
| 看锁、工作树和重叠文件 | `shadow-check locks`、`shadow-check worktrees`、`shadow-check overlaps` | `git-safety_list_file_locks`、`git-safety_check_branch_overlaps`；释放有 `git-safety_release_file_lock` |
| 创建快照或准备版本说明 | `shadow-check snapshot before-edit`、`shadow-check release-notes HEAD~1` | `git-safety_create_snapshot`、`generate_release_notes` |

## 飞书任务

先在「资料源 → 飞书」绑定个人账号。已有账号遇到 `FEISHU_TASK_SCOPE_REQUIRED` 时，可用同一入口重新扫码补授权。自建应用还需要在飞书开放平台开通对应的 Task v2 权限。

桌面端在任务详情的「评论」区可发送纯文本评论。发送评论需要 `task:comment:write`。详情使用 `contact:user.basic_profile:readonly` 查询负责人、关注者和评论作者的姓名，未能获取姓名时会保留成员 ID 缩写。

| 操作 | CLI 示例 | MCP 工具 |
| --- | --- | --- |
| 查我的未完成任务 | `shadow-check feishu-tasks list --mine --status open --json` | `list_feishu_tasks` |
| 查指定清单 | `shadow-check feishu-tasks list --tasklist <guid> --json` | `list_feishu_tasks` |
| 查看详情及评论 | `shadow-check feishu-tasks show <task_guid> --json` | `get_feishu_task` |
| 记录接管 | `shadow-check feishu-tasks claim <task_guid> --comment "开始处理" --json` | `claim_feishu_task` |
| 回填并在严格诊断通过后标记完成 | `shadow-check feishu-tasks report <task_guid> --comment "已验收" --complete --require-clean-check --json` | `report_feishu_task` |

`shadow-daemon feishu-tasks` 使用同样的参数。查询、接管和回填需要当前项目的守护进程在线。接管会创建 Loom Git 安全快照，并在飞书评论中记录项目目录名、分支和快照引用。

「允许 Harness 标记完成」是本机用户级开关，默认关闭。可在卡片切换，也可运行 `shadow-check feishu-tasks settings --allow-complete true --json`。回填评论成功但完结失败时，命令返回非零退出码及 `error.commentId`，可凭此核对飞书记录。

## 工作台与用户环境

| 场景 | 起点 | 影响范围 |
| --- | --- | --- |
| 环境自检和守护进程 | `shadow-check doctor --json`、`bootstrap --strict`、`daemon status`、`daemon stop` | 本机环境和当前项目 |
| 打开特定桌面页 | `shadow-check ui --module git-safety --project .` | 桌面主窗口 |
| 登记项目、浏览历史 | `shadow-check workspaces list`、`shadow-check history list --project .` | 登记表属于本机用户，历史可按项目查看 |
| 发现扩展 | `shadow-check plugins`、`shadow-check skills list` | 本机安装情况 |
| 检查端口归属 | `shadow-check ports list --json` | 本机监听进程。先核对 PID 和用途 |
| 配置 Agent 及规则 | `shadow-check setup <客户端> --project .`、`shadow-check rules show` | 可能写入客户端的用户设置和规则文件 |
| 飞书授权和读取 | `shadow-check feishu status`、`shadow-check feishu list --url <链接>` | 当前账号可见的远端数据 |

`guard` 还接受客户端传来的编辑事件，MCP 提示词与 MCP 工具在客户端中也可能分开显示。`summarize_feishu_table` 属于提示词。不同客户端可呈现带服务器前缀的名称，请展开调用记录确认实际工具。

[CLI 解析和帮助](https://github.com/TaiAiAc/quiteer-loom/blob/main/crates/shadow-check/src/main.rs) · [MCP 工具注册](https://github.com/TaiAiAc/quiteer-loom/blob/main/modules/toolchain/src/mcp/server.ts)

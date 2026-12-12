# CLI 与 MCP 对照

本页按 **v0.4.0** 源码整理。顶栏「下载」指向最新正式版。若下载的是 **v0.3.9**，请用[升级对照表](#git-安全与旧版名称)中的旧版 Git 工具名，例如 `list_file_locks`。v0.4.0 对应 `git-safety_list_file_locks`。

先用 `shadow-check --version` 核对本机 CLI，再在客户端查看当前服务的 `tools/list`。客户端可能另加服务前缀，表中列出服务返回的工具名。

## 按意图查命令

以下示例在目标仓库根目录执行。`--project .` 指当前目录，`<文件>` 等占位符请替换成真实值。表中「在线」指该工作区的本机 daemon 已就绪，「可启动」指命令会尝试启动 daemon，「本机」指无需该进程。远端数据还需要网络和相应账号权限。读操作也可能留下运行日志和缓存。

```sh
shadow-check status --project . --json
shadow-check plugin list --project . --json
```

`status` 返回 `OFFLINE` 时先运行 `shadow-check bootstrap --project . --strict`，然后重新查 `status`。核对 `ok: true` 和 `result.projectRoot`。`plugin list` 能尝试启动 daemon，**请在它之前检查原始连接状态**。

| 意图与归属 | CLI 示例 | MCP 工具 | 连接与写入 |
| --- | --- | --- | --- |
| 内核 · 检查连接 | `shadow-check status --project . --json` | `get_daemon_status` | 探测在线状态。MCP 还返回 `mcpPath`，可与实际启动配置对照 |
| 内核 · 项目栈 | `shadow-check context --strict` | `get_project_context` | 在线，读依赖、别名与登记来源 |
| 内核 · 仓库地图 | `shadow-check map --focus src --budget 1200` | `get_repo_map` | CLI 本机，MCP 在线。读项目结构 |
| 内核 · 文件骨架 | `shadow-check skim src/app.ts` | `read_code_skeleton` | CLI 本机，MCP 在线。读指定文件 |
| 内核 · 影响范围 | `shadow-check impact src/app.ts --json` | `get_file_impact` | 在线，读导出与引用关系，留意 `incomplete` |
| 内核 · 桌面通信 | `shadow-check ipc-check --strict` | `check_ipc_bridge` | 在线，静态核对 Electron 或 Tauri 调用 |
| 前端诊断 `frontend-diagnostics` | `shadow-check check src/app.ts --fresh --strict --json` | `get_diagnostics` | 在线，在影子目录检查。MCP 可传 `refreshLint: true`，严格验收使用 CLI |
| 内核 · 调用记录 | `shadow-check telemetry --strict --json` | `get_telemetry` | 在线，查询工作区统计 |
| 内核 · 发布清单 | `shadow-check release-notes HEAD~1` | `generate_release_notes` | 在线，读取 Git、已完成待办和归档，输出 Markdown |

`shadow-check src/app.ts --fresh --strict` 与显式 `check` 等价。诊断在严格模式下默认以 `0` 表示通过，`1` 表示未能完成验证，`2` 表示有诊断错误。检查 `result.lintFailure` 和 `result.typecheckFreshness.status`。仅有 `ok: true` 不能说明代码无错。详见[诊断状态](/guide/state-machines)。

## 工作区待办

待办属于内核的工作区队列，和个人 AI 记忆、飞书任务分开。以下 CLI 都通过 daemon 访问工作区。

| 意图 | CLI 示例 | MCP 工具 | 写入范围与例外 |
| --- | --- | --- | --- |
| 查看 | `shadow-check todo --strict --json` | `list_todos` | 读工作区待办。MCP 调用失败时可能回读磁盘 |
| 添加 | `shadow-check todo add "核对标题"` | `add_todo` | 添加本地记录 |
| 编辑 | — | `update_todo` | 修改标题、备注、优先级或状态 |
| 完成 | `shadow-check todo done <编号>` | `update_todo_status` | 更新本地状态 |
| 删除 | `shadow-check todo rm <编号>` | `delete_todo` | 删除本地记录，先确认编号 |

MCP 的 `add_todo` 与 `update_todo` 在 `ENOENT` 或 `ECONNREFUSED` 时可以直接写工作区存储。`delete_todo` 和 `update_todo_status` 需要在线。验证接入时先用 `get_daemon_status` 对照项目根目录，参见[让 Agent 读到待办](/guide/ai-agents)。

## Git 安全与旧版名称

`git-safety` 提供以下四项能力，均要求 daemon 在线。**旧 CLI 短命令仍可用。MCP 客户端需要按实际版本选择名称。** 若切换过版本，重连后再查看 `tools/list`。插件被停用时四项均隐藏，关闭快照能力时还会单独隐藏创建快照的工具。

| v0.4.0 CLI | 兼容短命令 | v0.4.0 MCP | v0.3.9 MCP |
| --- | --- | --- | --- |
| `shadow-check plugin git-safety locks` | `shadow-check locks` | `git-safety_list_file_locks` | `list_file_locks` |
| `shadow-check plugin git-safety locks unlock <文件>` | `shadow-check locks unlock <文件>` | `git-safety_release_file_lock` | `release_file_lock` |
| `shadow-check plugin git-safety overlaps` | `shadow-check overlaps` | `git-safety_check_branch_overlaps` | `check_branch_overlaps` |
| `shadow-check plugin git-safety snapshot before-edit` | `shadow-check snapshot before-edit` | `git-safety_create_snapshot` | `create_snapshot` |

- 查询锁会读取影子租约，首次访问可能迁移旧文件。释放会修改租约。**CLI 省略 `unlock` 后的文件会释放全部租约。** MCP 可同时传 `file` 与 `sessionId` 来限定范围。
- 重叠检查只读工作树与分支。创建快照写入 `refs/quiteer-snapshots/*`，未跟踪文件不会纳入快照。详见[文件锁与恢复](/guide/modules)。
- `shadow-check plugin git-safety snapshot list` 与 `shadow-check snapshot list` 在本机读快照。`shadow-check worktrees` 是本机 Git 工作树列表，属于内核。这两项均无单独 MCP 工具。
- 编辑前 Hook 的 `shadow-check plugin git-safety guard` 兼容 `shadow-check guard`。在线时可申请租约，离线放行不能证明文件无人占用。

## 来源、蓝湖与任务包

下表的读取与写入都经工作区 daemon。接口与场景文档由内置文档读取器处理，飞书由 `quiteer-plugin-feishu-tables` 处理，蓝湖由 `lanhu-design` 处理。跨来源的 MCP 工具保留内核名称。

| 意图 | CLI 示例 | MCP 工具 | 范围 |
| --- | --- | --- | --- |
| 列出登记来源 | `shadow-check sources --strict` 或 `shadow-check task --strict` | `list_sources` | 仅登记信息。MCP 在部分离线情形可读本地目录 |
| 登记接口 | `shadow-check sources add api-doc <别名> <链接>` | — | 写工作区来源登记 |
| 登录文档 | `shadow-check sources login <别名> status` | — | `status` 查看状态，`start`、`finish`、`forget` 管理本地登录会话 |
| 按别名或问题读取 | `shadow-check pull <别名>` | `pull_source` | 按来源策略读取，可能写影子缓存或任务包 |
| 按任务查来源 | `shadow-check task <任务ID或别名>` | `get_task_packet` | 重新按来源策略读取，旧参数 `version` 不选择归档版本 |
| 管理归档 | — | `manage_task_version` | 固定、取消固定或清理本地版本。清理和删除需 `confirmed: true` |
| 查看蓝湖目录 | `shadow-check plugin lanhu-design sources catalog <别名> get` | — | 兼容 `shadow-check sources catalog <别名> get`，读取本地目录状态 |
| 重新读取蓝湖 | `shadow-check pull <别名> --fresh` | `pull_source` | 明确要求刷新才访问远端，普通查询读带时间的本地快照 |
| 回填飞书表格 | `shadow-check feishu report-back --url <链接> --record-id <ID> --note "已核验"` | `report_back_source` | 写远端记录。CLI 表格命令可启动 daemon。MCP 需在线 |

`shadow-check plugins` 是旧的来源列表入口。查询已安装的工作区插件请用 `shadow-check plugin list --json`。`summarize_feishu_table` 属于 MCP 提示词，在 `prompts/list` 中查找。详见[登记链接读取规则](/guide/harness-startup#harness-每次读取登记链接)。

## 飞书任务

飞书任务由 `quiteer-plugin-feishu-tables` 提供。先在「飞书表格」绑定个人账号。以下四项都需要项目 daemon 在线、有效登录和对应的飞书 Task v2 权限。

| 意图 | CLI 示例 | MCP 工具 | 范围 |
| --- | --- | --- | --- |
| 查我的未完成任务 | `shadow-check feishu-tasks list --mine --status open --json` | `quiteer-plugin-feishu-tables_list_feishu_tasks` | 只读。指定清单时用 `--tasklist <guid>` 替代 `--mine` |
| 查详情与评论 | `shadow-check feishu-tasks show <task_guid> --json` | `quiteer-plugin-feishu-tables_get_feishu_task` | 只读 |
| 记录接管 | `shadow-check feishu-tasks claim <task_guid> --comment "开始处理" --json` | `quiteer-plugin-feishu-tables_claim_feishu_task` | 调用 Git 安全创建快照，并向飞书写入含项目、分支和快照引用的评论 |
| 回填进度 | `shadow-check feishu-tasks report <task_guid> --comment "已验收" --require-clean-check --json` | `quiteer-plugin-feishu-tables_report_feishu_task` | 严格诊断通过后写评论。额外指定 `--complete` 才请求完成任务 |

`shadow-check plugin quiteer-plugin-feishu-tables feishu-tasks list --mine --json` 也可使用，`shadow-daemon feishu-tasks` 接受对应参数。`shadow-check feishu-tasks settings --json` 在本机读取完成权限。`settings --allow-complete true` 会打开用户级「允许 Harness 标记完成」，默认关闭。

评论写入成功但任务完成状态未确认时，检查 `error.commentId` 并核对飞书原记录。遇到 `FEISHU_TASK_SCOPE_REQUIRED` 时补授权，`FEISHU_TASK_COMPLETION_DISABLED` 表示本机未允许完成，`FEISHU_TASK_DIAGNOSTICS_FAILED` 表示严格检查未通过。

## 插件市场与运行态

以下管理命令可启动 daemon，操作范围为 `--project` 指定的工作区。没有对应的通用 MCP 管理工具。请先用[插件目录](/plugins/)或 `plugin list` 确认插件 ID。

| 目的 | CLI 示例 | 结果或写入 |
| --- | --- | --- |
| 查目录、查运行态 | `shadow-check plugin list --json`、`shadow-check plugin status --json` | 查看 `result` 下的目录或 `result.plugins` 下的状态。两条命令都不带插件 ID |
| 体检、查看日志 | `shadow-check plugin doctor <id> --json`、`shadow-check plugin logs <id> --tail 20 --json` | 核对环境与最近调用，体检会更新检查结果 |
| 启用、停用 | `shadow-check plugin enable <id> --json`、`shadow-check plugin disable <id> --json` | 改工作区开关，可能同步用户级 AI 客户端配置 |
| 读写配置 | `shadow-check plugin config get <id> --json`、`shadow-check plugin config set <id> --key <键> --value <值> --json` | 写用户目录下的项目设置。DBHub 的 `dsn` 和 Sentry 的 `authToken` 必须使用 `--stdin` 替代 `--value` |
| 清插件缓存 | `shadow-check plugin cache clear <id> --json` | 清理指定插件的生成物，Git 租约保留 |
| 重启、恢复 | `shadow-check plugin restart <id> --json`、`shadow-check plugin recover <id> --json` | 重启已启用的运行时。已熔断时先排除原因再恢复，恢复会重置失败计数并体检 |

若启停失败，先读 `toggle.workspaceUpdated`、`toggle.enabled` 与 `toggle.harnessSync`。工作区已更新而客户端同步失败时，先[查两阶段状态](/guide/harness-startup#同步失败后先查两个状态)，再决定是否重试。

## 专项插件

除端口雷达外，下表 CLI 通过插件管理入口连接或启动 daemon。主 MCP 服务上的 DBHub 和 Sentry 工具需要在线。Context7 与 Flutter 使用独立的受管 MCP 服务，代理可尝试启动 daemon。

| 归属与意图 | CLI 示例 | MCP 工具 | 数据边界 |
| --- | --- | --- | --- |
| `port-radar` 查监听端口 | `shadow-check plugin port-radar ports list --json`，兼容 `shadow-check ports list --json` | — | 本机读取监听进程。`ports kill <PID>` 会终止系统进程，先核对进程归属 |
| `context7` 扫描依赖 | `shadow-check plugin context7 scan --json` | `context7_scan_dependencies` | 读取本机项目声明 |
| `context7` 查询库文档 | — | `context7_resolve_library_id`、`context7_query_docs` | 经 `loom-context7` 访问外部文档服务 |
| `graphify` 构建与查图 | `shadow-check plugin graphify build --json`、`shadow-check plugin graphify query node <名称> --json` | — | 写插件缓存，查询读取已构建的图 |
| `dbhub` 探查结构 | `shadow-check plugin dbhub schema --object-type table --json` | `dbhub_schema` | 只读访问目标数据库的结构 |
| `flutter-dart` 查看设备与调试会话 | `shadow-check plugin flutter-dart devices --json`、`shadow-check plugin flutter-dart session-status --json`、`shadow-check plugin flutter-dart runtime-errors --json` | 在 `loom-flutter-dart` 中查看 `tools/list`，实际名称带 `flutter-dart_` 前缀 | 查询本机设备或已连接的调试会话 |
| `web-electron-verify` 核验已运行页面 | `shadow-check plugin web-electron-verify attach-check --json`、`shadow-check plugin web-electron-verify capture-bundle --json` | — | 附着到已授权的页面。采集会在插件缓存写截图和日志 |
| `sentry-observability` 查异常 | `shadow-check plugin sentry-observability list_issues --json` | `sentry-observability_list_issues` | 只读访问已配置的 Sentry |
| `sentry-observability` 取现场包 | `shadow-check plugin sentry-observability get_crash_packet --issue-id <ID> --json` | `sentry-observability_get_crash_packet` | 只读获取最近事件 |
| `sentry-observability` 查发版回归 | `shadow-check plugin sentry-observability release_regressions --release <版本> --json` | `sentry-observability_release_regressions` | 只读查询指定版本的异常 |

## 工作台与用户环境

这些命令没有同名 MCP 工具。`shadow-check doctor` 和 `shadow-check plugin doctor <id>` 分别用于环境自检与单个插件体检。

| 意图与归属 | CLI 示例 | 连接与写入 |
| --- | --- | --- |
| 内核 · 自检 | `shadow-check doctor --project . --json` | 本机检查运行时和缓存可写性。查看 JSON 的 `ok` |
| 内核 · 管理进程 | `shadow-check bootstrap --project . --strict`、`shadow-check daemon stop --project .` | 启动或停止当前项目的 daemon |
| 内核 · 打开工作台 | `shadow-check ui --module plugins-hub --project .` | 本机打开已安装的桌面应用 |
| 内核 · 工作区和历史 | `shadow-check workspaces list`、`shadow-check history list --project .` | 本机用户级登记和操作记录 |
| `ai-harness` · 管理自动接入 | `shadow-check harness status`、`shadow-check harness sync --project .` | 本机，后者按开关同步客户端用户配置 |
| `ai-harness` · 手动接入 | `shadow-check setup codex --project . --no-rules`、`shadow-check setup deepseek --project . --json` | 本机，前者写用户配置和 Hooks，后者生成 DSH 项目启动文件 |
| 内核 · 规则与 Skills | `shadow-check rules show`、`shadow-check skills list` | 本机，分别查看规则文件位置与可安装清单。`rules sync` 和 `skills install <id>` 会改动用户环境 |
| `quiteer-plugin-feishu-tables` · 账号与表格 | `shadow-check feishu status`、`shadow-check feishu list --url <链接>` | 账号检查无需项目 daemon。表格读取可启动 daemon 并访问远端 |

## 按错误码决定下一步

插件命令的失败结果通常包含 `ok: false`、`code`、`message`、`incomplete: true`。部分 CLI 把错误码放在 `error.code`，部分命令只在标准错误输出详情。脚本同时检查退出码和结构化结果。对支持 `--strict` 的查询，自动验收时请显式开启，避免把离线跳过当作通过。

| 错误码 | 建议操作 |
| --- | --- |
| `OFFLINE`、`PLUGIN_RUNTIME_UNAVAILABLE` | 先核对项目路径，检查运行时是否完整，恢复 daemon 后再次查状态 |
| `INVALID_PLUGIN_REQUEST`、`INVALID_PLUGIN_MANIFEST`、`PLUGIN_NOT_FOUND` | 按当前版本核对命令、插件 ID 和清单 |
| `PLUGIN_DISABLED`、`PLUGIN_CONFLICT`、`PLUGIN_BUSY` | 查看开关、`conflicts` 和当前任务。只有确认要停用冲突方时才用 `plugin enable <id> --switch` |
| `PLUGIN_CONFIG_INVALID`、`PLUGIN_DOCTOR_FAILED` | 核对字段、凭据和体检结果。涉及客户端写入时再看 `toggle` |
| `PLUGIN_CIRCUIT_OPEN` | 查看日志，排除持续失败的原因后执行 `plugin recover <id>` |
| `PLUGIN_TIMEOUT`、`PLUGIN_PROCESS_EXIT`、`PLUGIN_CALL_FAILED` | 检查依赖和日志，写操作先查目标状态 |
| `PLUGIN_STORAGE_UNSAFE`、`PLUGIN_STORAGE_ERROR` | 检查影子目录的路径和权限，不要把缓存移入宿主仓库 |
| `TODO_WRITE_UNCONFIRMED`、`WRITE_UNCONFIRMED`、`FEISHU_TASK_WRITE_UNCONFIRMED` | 响应缺失时写入可能已发生。先查待办、租约、快照、来源或飞书原记录，再决定是否重试 |

下一步可查看[插件恢复](/guide/plugin-recovery)、[版本迁移](/guide/migrate-040)和[按症状排错](/guide/troubleshooting)。

本页核对依据为 [CLI 分派](https://github.com/TaiAiAc/quiteer-loom/blob/300554cc22c535356052499e41f4735b251d2215/crates/shadow-check/src/main.rs)、[插件参数](https://github.com/TaiAiAc/quiteer-loom/blob/300554cc22c535356052499e41f4735b251d2215/modules/toolchain/src/cli/plugin-cli.ts)、[MCP 注册](https://github.com/TaiAiAc/quiteer-loom/blob/300554cc22c535356052499e41f4735b251d2215/modules/toolchain/src/mcp/server.ts)和[受管工具筛选](https://github.com/TaiAiAc/quiteer-loom/blob/300554cc22c535356052499e41f4735b251d2215/modules/toolchain/src/mcp/managed.ts)。

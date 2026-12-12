# 插件治理协议

Quiteer Loom v0.4.0 由工作区守护进程管理插件注册、启用、调用和恢复。完整的分类、清单名称、运行模式和界面声明见[插件市场协议 v1](./plugin-market.md)。

## 注册与命名

市场先注册随包插件，再按目录名排序读取用户目录中的 v1 清单。内置目录共有 4 类、12 个插件。

| 分类 | 插件 ID |
| --- | --- |
| 协作与资料源 · `collaboration` | `quiteer-plugin-feishu-tables`、`lanhu-design` |
| AI 接入与知识 · `ai-knowledge` | `ai-harness`、`context7`、`graphify` |
| 研发诊断与工具 · `dev-diagnostics` | `frontend-diagnostics`、`flutter-dart`、`dbhub`、`web-electron-verify` |
| 研发运维与安全 · `dev-ops` | `port-radar`、`git-safety`、`sentry-observability` |

`plugins/antigravity` 是客户端接入包。飞书插件位于 `modules/plugins/feishu-tables`，沿用完整协议 ID `quiteer-plugin-feishu-tables`。蓝湖的市场 ID 为 `lanhu-design`，来源登记兼容 `quiteer-plugin-lanhu`。用户插件 ID 必须与目录名一致，以小写 ASCII 字母或数字开头，其余还可使用连字符，最长 64 个字符。Windows 设备名保留。

| 声明 | 示例 | 校验与用途 |
| --- | --- | --- |
| `capabilities` | `["lint","typecheck","fresh-diagnostics"]` | 可省略。字符串描述能力，具名贡献使用 `{ kind, name }` |
| MCP 工具 | `sentry-observability_get_crash_packet` | 插件 ID 本身，或 ID 加下划线和工具名。外部 stdio 工具由代理添加前缀 |
| CLI 子命令 | `loom plugin dbhub schema` | 清单写作 `dbhub schema`，以插件 ID 为首个词 |
| Hook | `loom guard` | Git 安全声明的写入前检查入口 |
| 导航 | `"navSlot": {"title":"索引","route":"example/index"}` | 示例插件 `example` 的路由。取 ID 本身或 ID 下的路径，工作区页面声明 `workspaceRoute` |
| `readonly` | `true` | 描述业务操作的只读语义。前端项目诊断、DBHub、Sentry 显式声明此值 |
| `conflictsWith` | `["another-engine"]` | 引用其他插件 ID，任意一方声明即可建立互斥关系 |

注册表按类型检查命令、工具和 Hook，另外检查路由与 Skill 名称。校验通过后才登记贡献。用户清单不能覆盖内置 ID。顶栏根据可用宽度、固定项和当前页面分配空间，溢出的页面进入「更多」。

## 互斥切换

`loom plugin enable <id> --json` 先检查已启用的插件。假设示例插件 `first` 与 `second` 互斥，启用 `first` 时 CLI 退出非零，返回结构中会包含以下字段。

```json
{
  "ok": false,
  "code": "PLUGIN_CONFLICT",
  "incomplete": true,
  "message": "Enabled plugins conflict with first",
  "conflicts": [
    { "target": "first", "enabled": "second", "reason": "conflictsWith" }
  ]
}
```

确认可以停用冲突项后，用 `loom plugin enable first --switch --json`，对应 IPC 参数 `switchConflicts: true`。守护进程检查目标和各冲突方都空闲，先停用冲突方再启用目标。若有插件忙，返回 `PLUGIN_BUSY`。桌面会列出待停用项并请求确认。

岗位预设用于批量选择插件。首次引导提供「通用办公 / 产品」「测试验收」「前端开发」「后端 / 全栈」，插件市场还提供「跨端客户端」。选择「仅追加」会保留当前组合。若结果不符合预期，用 `loom plugin list --json` 逐项核对启用状态。

## 宿主配置归属

`ai-harness` 负责 Codex、Claude Code、Cursor、Antigravity 和 DeepSeek 的托管配置。Rust CLI、桌面手动配置和自动同步共用写入锁。配置在内存中合并，通过同目录临时文件重命名发布。个人同名条目会产生冲突诊断。`~/.config/quiteer-loom/harness/managed-files.json` 记录文件和插件的归属，供下次同步核对。

名为 `example` 的插件可以在清单中声明以下字段。

```json
{
  "mcpServer": { "command": "node", "args": ["server.mjs"] },
  "skills": [
    { "name": "example_inspect", "description": "读取索引", "instructions": "列出当前工作区索引最近更新的条目。" }
  ]
}
```

已启用插件的独立 MCP 入口使用 `loom-<id>`。代理将工具请求交给工作区守护进程，每次调用检查启用状态和熔断器。用户安装的 stdio 模块必须位于插件目录内，并使用支持 `--permission` 的 Node 运行时。文件读取限于模块目录和独立缓存，写入限于缓存。Skill 通过托管 MCP 的 prompts 接口提供，显示方式由客户端决定。

首次同步使用 `loom harness sync --project <目录>`。已有托管配置时，开关变更会尝试同步贡献。若返回 `toggle.workspaceUpdated: true` 且 `toggle.harnessSync: "failed"`，工作区已更新，外部配置仍需排查。用 `loom plugin doctor ai-harness --json` 核对客户端状态，修复冲突后再同步。

## 运行时与缓存

插件任务、stdio 调用及体检和重启适配器单次执行上限为 30 秒。超时触发 `AbortSignal`，进程适配器终止子进程。清理完成前仍占用插件，避免并发写入同一份缓存。

同一插件连续三次计入失败的调用会触发 `circuit_open`。成功调用清零，失败计数随工作区设置保留。熔断期间任务和重启都被阻止。用 `loom plugin logs <id> --tail 100 --json` 检查原因，修复后执行 `loom plugin recover <id> --json` 清零并重新体检。若体检失败，结果会记为一次新的失败。

默认缓存位于 `~/.cache/shadow-toolchain/<project-hash>/plugins/<plugin-id>/`。缓存管理会检查路径、符号链接和硬链接，随包原生工具仍按系统进程权限运行。飞书原有的 `plugins/feishu-tables` 缓存迁移至 `plugins/quiteer-plugin-feishu-tables`。清理这一目录会删除其中的任务包、附件和恢复副本，凭据单独保存。

## 前端诊断与共享入口

`frontend-diagnostics` 将 Oxlint 和 TypeScript / Vue 类型检查接入工作区。清单声明 `lint`、`typecheck`、`fresh-diagnostics`，配置项为 `lintEnabled` 和 `typecheckEnabled`。使用 `shadow-check --fresh` 或 MCP `get_diagnostics` 请求诊断。`get_diagnostics` 和 `trigger_lint` 是共享 IPC 方法。插件停用或结果不完整时，不应仅凭错误数为零判定通过。

`list_sources`、`pull_source` 和 `report_back_source` 是跨来源入口。飞书表格的拉取、回填和工作区任务调用受插件状态约束。Task v2 的专用 MCP 工具使用 `quiteer-plugin-feishu-tables_` 前缀，读取任务、评论交接与表格回填是不同的操作。

## 原生运维插件

| 插件 | 命名空间与兼容入口 | 操作边界 |
| --- | --- | --- |
| `port-radar` | `loom plugin port-radar ports list`、`loom plugin port-radar ports kill`，保留 `loom ports` | 列出监听端口按需读取系统状态。终止进程会影响本机服务，先核对 PID |
| `git-safety` | `loom plugin git-safety snapshot`、`locks`、`overlaps`，保留 `loom snapshot`、`loom locks`、`loom overlaps` 和 `loom guard` | 快照使用 `refs/quiteer-snapshots/*`，不包含未跟踪文件。停用后暂停该工作区的锁保护 |
| `sentry-observability` | `loom plugin sentry-observability` 下提供 `list_issues`、`get_crash_packet` 和 `release_regressions`，兼容 `loom plugin sentry_list_issues` 等旧命令 | 按配置只读查询自建 Sentry，MCP 使用 `sentry-observability_` 前缀 |

端口雷达与 Git 安全的原生操作和工作区守护进程共享 `<id>.failures` 计数。Git 文件租约首次访问时从工作区缓存根迁移到 `plugins/git-safety/locks.json`。停用或清缓存不会主动删除租约。

Git 安全的 MCP 工具为 `git-safety_create_snapshot`、`git-safety_list_file_locks`、`git-safety_release_file_lock` 和 `git-safety_check_branch_overlaps`。内部 IPC 继续使用 `create_snapshot`、`list_file_locks`、`release_file_locks` 和 `scan_branch_overlaps`。插件停用后，相关 MCP 工具隐藏。

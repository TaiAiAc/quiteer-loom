# 插件治理协议

## 注册与命名

市场读取 v1 Manifest，先注册随包插件，再按目录名排序读取用户安装的描述符。插件 ID 与目录名一致，由小写 ASCII 字母、数字和连字符组成，最长 64 个字符。Windows 设备名保留。内置飞书插件沿用既有协议 ID `quiteer-plugin-feishu-tables`。

| 声明 | 示例 | 约束 |
| --- | --- | --- |
| `capabilities` | `["source-reader", {"kind":"mcp","name":"dbhub_schema"}]` | 可省略。字符串描述能力，具名 CLI、MCP 和 hook 贡献使用既有对象格式。 |
| MCP 工具 | `sentry-observability_get_crash_packet` | 插件 ID 本身或插件 ID 加下划线及工具名。外部 stdio 服务由代理添加前缀。 |
| CLI 子命令 | `loom plugin dbhub schema` | Manifest 中写作 `dbhub schema`。管理命令由内核提供。 |
| L3 导航 | `"navSlot": {"title":"事件","route":"sentry-observability/issues"}` | 路由取 ID 本身或 ID 下的路径段。内置工作区适配器可继续声明 `workspaceRoute`。顶栏最多展示四个 L3 入口，其余进入「更多」。 |
| `readonly` | `true` | 描述业务操作的只读语义。Sentry 适配器使用 GET，DBHub 使用只读查询工具列表。 |
| `conflictsWith` | `["another-engine"]` | 填写插件 ID。任意一方声明即可建立互斥关系。 |

注册表按贡献类型检查名字，在所有检查通过后一次提交注册。缺失适配器、非法路径、命名越界和重名会产生诊断。既有内核操作（例如跨来源的 `pull_source` 和前端诊断共享入口 `get_diagnostics`、`trigger_lint`）由内核持有。

## 互斥切换

`loom plugin enable <id> --json` 先检查工作区中已启用的插件。冲突时 CLI 退出非零，IPC 与 CLI 返回相同的结构。

```json
{"ok":false,"code":"PLUGIN_CONFLICT","incomplete":true,"message":"Enabled plugins conflict with first","conflicts":[{"target":"first","enabled":"second","reason":"conflictsWith"}]}
```

`loom plugin enable first --switch --json` 对应 IPC 参数 `switchConflicts: true`。守护进程检查所有冲突方均为空闲，先写入冲突方的停用状态，再写入目标的启用状态。运行中的调用返回 `PLUGIN_BUSY`。切换中断后可重试同一命令。桌面插件中心和详情页会列出待停用的插件并要求确认。

## 宿主配置归属

Codex、Claude Code、Cursor、Antigravity 和 DeepSeek 的宿主配置由 `ai-harness` 写入。Rust CLI、桌面手动配置和自动同步共用写入锁。每个目标文件在内存中合并后通过同目录临时文件重命名发布。用户自有的同名条目会产生冲突诊断。写入日志位于用户配置目录下的 `quiteer-loom/harness/managed-files.json`，记录每个文件及插件的所有权，可在下次同步时核对中断的写入。

插件通过 Manifest 声明贡献。例如，名为 `example` 的插件可包含以下字段。

```json
{
  "mcpServer": { "command": "node", "args": ["server.mjs"] },
  "skills": [{"name":"example_inspect","description":"读取索引","instructions":"读取当前工作区的索引并列出最近更新的条目。"}]
}
```

已启用插件的独立 MCP 入口使用 `loom-<id>`。代理把工具请求交给工作区守护进程，在每次调用时检查启用状态和熔断器。用户安装的 stdio 模块必须位于插件目录内，并使用支持 `--permission` 的 Node 运行时。其文件读取权限限于模块目录和独立缓存，写入权限限于缓存。Skill 通过托管 MCP 的 prompts 接口提供。宿主工具是否显示 prompt 取决于客户端支持情况。

同步依据当前工作区的启用列表重建贡献。禁用插件时，写入者回收该 ID 的配置和 Skill，保留其他插件及个人条目。首次自动接入使用 `loom harness sync --project <目录>`。排查手动修改导致的所有权冲突时，可运行 `loom plugin doctor ai-harness` 查看各客户端的状态。

## 运行时与缓存

插件任务、stdio 调用及 doctor/restart 适配器共用 30 秒上限。缓存目录遍历设 15 秒预算，状态扫描定期让出事件循环。配置回收子进程的预算为 15 秒。超时触发 AbortSignal，进程适配器终止子进程；清理完成前仍占用插件，以免后续操作同时写入同一份缓存。

同一插件连续失败三次进入 `circuit_open`（桌面显示「已熔断」）。成功调用清零，失败计数保存在该工作区插件设置中，重启守护进程后继续生效。熔断期间阻止任务和重启。用 `loom plugin logs <id>` 检查原因，修复后执行 `loom plugin recover <id>` 清零并重新运行 doctor。探测失败会返回检查结果并记为新的失败。也可在桌面状态条查看日志、恢复或禁用插件。

默认缓存位于 `~/.cache/shadow-toolchain/<project-hash>/plugins/<plugin-id>/`。路径验证拒绝绝对路径、父目录跳转、符号链接、特殊文件及指向目录外的硬链接。飞书旧的 `plugins/feishu-tables` 目录在首次加载时迁移到完整插件 ID。项目根目录、配置和凭据通过不同的接口传递。随包原生工具仍使用系统进程权限，缓存路径校验适用于 Loom 管理的缓存操作。

## 原生运维插件

`loom plugin port-radar ports list` 与 `loom plugin git-safety snapshot list` 使用各自的命名空间。原有 `loom ports`、`loom snapshot`、`loom locks`、`loom overlaps` 入口仍可用。Git 安全向 MCP 注册 `git-safety_create_snapshot`、`git-safety_list_file_locks`、`git-safety_release_file_lock` 和 `git-safety_check_branch_overlaps`，内部 IPC 方法沿用原名。

Rust CLI 与桌面端的原生操作共用 30 秒预算。两个插件的失败计数保存在工作区设置目录的 `<id>.failures`，守护进程会在查询状态或执行任务前同步离线调用的结果。Git 文件租约首次访问时从工作区缓存根迁移至 `plugins/git-safety/locks.json`，禁用插件或清理生成文件时保留租约。端口雷达按需读取系统状态。

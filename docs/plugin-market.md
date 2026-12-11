# Loom 插件市场协议 v1

`@shadow/protocol` 导出 `LoomPluginManifest`、`PluginCommands`、`PluginCommandResult` 和 `PluginRuntimeManager`。CLI 与 Tauri 通过每个工作区的 daemon 读取同一份状态、配置和调用记录。

## 清单与体检

用户级目录 `~/.config/quiteer-loom/plugins/<plugin-id>/plugin.json` 可提供 v1 声明式清单。目录名与 `id` 一致，`manifestVersion` 为 `1`。内置飞书插件在既有清单的 `market` 对象声明 v1 字段，沿用外层的身份和版本。

| `uiSurface` | 声明 |
| --- | --- |
| `toggle` | 可直接提供开关与体检 |
| `drawer` | 声明 `configSchema`，可提供配置和体检抽屉 |
| `workspace-page` | 声明 `workspaceRoute`，含 `routeId`、`label` 和 `icon` |

`capabilities` 的每项由 `kind` 和 `name` 组成，供调用方展示。声明执行模式或能力不会注册可执行入口。Loom 随运行时分发经集成的适配器。仅提供清单的插件会出现在列表和推荐中，体检返回缺少适配器，启用返回 `PLUGIN_RUNTIME_UNAVAILABLE`。目录在 daemon 首次访问市场时读取，更新清单后重新启动工作区 daemon。推荐检查工作区及三层内的子项目清单，不安装依赖或访问网络。

清单用 `category` 声明分类。`loom plugin list --json` 与 Tauri `plugin_list` 都在列表项及其 `manifest` 中返回同一规范值。

| 分类 | 含义 | 内置插件 |
| --- | --- | --- |
| `collaboration` | 协作与资料源 | 飞书、蓝湖 |
| `ai-knowledge` | AI 接入与知识 | AI 接入、Context7、Graphify |
| `dev-diagnostics` | 研发诊断与工具 | Flutter/Dart、DBHub、Web/Electron 验证 |
| `dev-ops` | 研发运维与安全 | 后续接入 |

旧清单的 `requirements` 映射到协作与资料源，`code-intel` 和 `docs` 映射到 AI 接入与知识，`security-ops` 映射到研发运维与安全，`database`、`verify`、`diagnostics` 及未识别或缺省值映射到研发诊断与工具。

适配器实现 `doctor(ctx)`，输出 `{ key, label, status, version?, detail?, installCmd? }[]`。`installCmd` 是供用户复制的文本。体检失败时返回 `PLUGIN_DOCTOR_FAILED` 及 `doctor.checks`，CLI 退出码为 1。列表只显示已运行体检的摘要，首次读取为 `null`。飞书使用只读的 CLI 安装检测，登录和安装仍通过既有命令执行。

`configSchema` 支持 `string`、`number` 和 `boolean`。必填字段在调用插件时检查。密钥字段使用 `type: "string"` 和 `secret: true`，禁止声明默认值。设置存于 `~/.config/quiteer-loom/plugin-settings/<project-hash>/<plugin-id>.json`，Unix 文件权限为 `0600`。配置读写响应均将已保存密钥替换为 `********`。CLI 按字段类型解析文本，Tauri 传入 JSON 原生类型。

## CLI 与 Tauri

独立 CLI 归档提供 `loom` 与 `shadow-check` 两个入口。CLI 的 `--project <dir>` 默认取当前目录。Tauri 参数使用 `projectRoot` 及表中其余参数，返回 JSON 对象。

| `loom plugin … --json` | Tauri 命令 | 其余参数 |
| --- | --- | --- |
| `list` | `plugin_list` | |
| `doctor <id>` | `plugin_doctor` | `id` |
| `enable <id>` | `plugin_enable` | `id` |
| `disable <id>` | `plugin_disable` | `id` |
| `config get <id>` | `plugin_config_get` | `id` |
| `config set <id> --key <k> --value <v>` | `plugin_config_set` | `id`, `key`, `value` |
| `cache clear <id>` | `plugin_cache_clear` | `id` |
| `status` | `plugin_status` | |
| `logs <id> --tail 100` | `plugin_logs` | `id`, `tail?` |
| `restart <id>` | `plugin_restart` | `id` |
| `recover <id>` | `plugin_recover` | `id` |

成功返回 `{ "ok": true, "result": ... }`。失败返回 `{ "ok": false, "code": "...", "message": "...", "incomplete": true }`，CLI 同时以非零状态退出。新命令需要支持 v1 的 daemon。

## 运行时语义

- 同一插件一次执行一个调用，并发调用返回 `PLUGIN_BUSY`，其他插件可同时运行。连续三次调用失败、超时或子进程异常退出会打开该插件的熔断。已熔断的调用返回 `PLUGIN_CIRCUIT_OPEN`。
- 子进程以插件缓存目录为工作目录，临时文件重定向至同一处。默认路径为 `~/.cache/shadow-toolchain/<project-hash>/plugins/<plugin-id>/`，工作区显式配置缓存根目录时沿用该目录。缓存清理拒绝符号链接、Windows 目录联接和指向宿主的路径。飞书的共享任务包仍通过原任务包接口读取，归属工作区归档，插件附件缓存可独立清除。
- `recover` 清零失败次数并解除熔断，保留延迟采样和最近体检。`restart` 还清除延迟与体检并执行已注册的重启逻辑。按次启动的 CLI 适配器在下一次调用时启动新进程。超时进程仍在退出时，恢复和清缓存返回 `PLUGIN_BUSY`。
- `status` 包含总数、按运行态计数、缓存字节数、每个插件状态与最近 50 条调用。延迟以毫秒表示，`p50LatencyMs` 取最近 100 个采样的下中位数，尚无调用时为 `null`。每个插件保留最近 500 条运行日志，默认 `tail` 为 100。遥测按完成顺序追加，时间戳标记调用开始时间。运行态、日志与调用流随工作区 daemon 的生命周期重置。
- 飞书工作区表格、来源拉取/回填和 daemon 的任务调用纳入运行时。延续既有不带工作区的飞书账户授权、安装和桌面个人任务入口。

## AI 接入

`ai-harness` 默认启用。桌面「AI 接入」页签跟随当前工作区的插件开关。停用会暂停该工作区的托管 MCP 和 Hooks，保留外部工具已同步的配置与既有全局偏好。重新启用后可继续同步。需要移除 Loom 管理的配置时，仍可使用 `loom harness off`。

`loom plugin doctor ai-harness --json` 检查本机 Codex、Claude Code、Cursor、Antigravity 和 DeepSeek Harness 的客户端配置、可用启动程序及 Loom 管理项是否仍匹配。`loom harness status|on|off|sync` 继续沿用现有状态和参数。DeepSeek 项目启动配置默认可生成，可在插件详情或通过 `loom plugin config set ai-harness --key deepseekProjectOverlay --value false --json` 按工作区关闭。

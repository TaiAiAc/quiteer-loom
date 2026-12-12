---
description: 对照 Quiteer Loom 12 个内置工作区插件的用途、依赖、权限、联网时机、桌面入口和最短验收命令。
---

# 12 个内置插件

先在桌面选定工作区，打开顶栏「插件」。可以从下方四类中挑选需要的插件，也可以从[岗位与预设](/guide/roles)开始。仓库里的 `plugins/antigravity` 是客户端接入包，不计入这 12 个工作区插件。

## 分清三个状态

| 启用状态 | 运行健康 | 配置同步 |
| --- | --- | --- |
| 「插件」卡片的开关决定当前工作区能否调用插件。推荐标签只表示项目技术栈匹配。 | 「运行态」显示空闲、运行中、降级或熔断。打开插件详情看体检结果，再执行下方验收命令。 | 「AI 接入」检查受管客户端的 MCP 与 Hooks。同步完成后，在客户端核对工具列表，必要时重连。 |
| `shadow-check plugin list --json` 查看 `enabled` | `shadow-check plugin status --json` 查看运行状态和近期调用 | `shadow-check harness status` 查看接入情况 |

如果 CLI 切换开关后提示同步失败，先核对返回的 `toggle.workspaceUpdated` 和 `toggle.harnessSync`。前者为 `true`、后者为 `failed` 时，工作区已保存变更。按[插件排障](/guide/plugin-recovery)处理同步，避免重复切换。

下方命令在目标项目根目录运行。先启用对应插件，再按指南完成授权或配置。若使用独立 CLI，请先用 `shadow-check daemon status` 确认工作区守护进程在线。

## 协作与资料源

### [飞书表格汇聚](/guide/harness-workflow) · `quiteer-plugin-feishu-tables`

- **入口与依赖**　顶栏「飞书表格」。默认使用官方 `lark-cli`，首次绑定时可按需安装。
- **权限与联网**　授权、拉取或回填时访问飞书。读表、写记录和任务评论取决于账号权限，完成任务还受本机开关控制。
- **最短验收**　`shadow-check feishu status` 查看绑定账号。表格访问权限需再对目标链接试读。

### [蓝湖原型](/plugins/lanhu) · `lanhu-design`

- **入口与依赖**　顶栏「蓝湖原型」。联网同步需要 Chrome、Chromium 或 Edge。
- **权限与联网**　读取公开页面或已授权原型，快照和截图保存在本机。登录、同步、拉取、刷新及失败页重试才需要访问站点。
- **最短验收**　将 `proto` 替换为已登记的来源别名，运行 `shadow-check sources catalog proto get` 核对同步和失败页数。

## AI 接入与知识

### [AI 接入](/guide/harness-startup) · `ai-harness`

- **入口与依赖**　顶栏「AI 接入」。需要已初始化的受支持客户端。
- **权限与联网**　检查本机配置，同步时写入用户级受管条目。配置检查在本地完成，安装外部工具时可能联网。
- **最短验收**　`shadow-check plugin doctor ai-harness --json` 核对受管配置与本机客户端是否一致。

### [Context7 依赖文档](/plugins/context7) · `context7`

- **入口与依赖**　「插件 → Context7 依赖文档 → 插件详情」。需要 Node.js 和 `context7-mcp` 或 `npx`。
- **权限与联网**　本地只读依赖清单。首次用 `npx` 下载包和查询上游文档时需要联网。
- **最短验收**　`shadow-check plugin context7 scan --json` 核对识别出的清单和库名。

### [Graphify](/plugins/graphify) · `graphify`

- **入口与依赖**　「插件 → Graphify → 环境体检」。需要 Python、固定版本的 Graphify 和 Leiden 后端。
- **权限与联网**　读取工作树，写入外置图谱缓存。安装依赖通常需要联网，建图和查询在本地完成。
- **最短验收**　`shadow-check plugin graphify build --json` 检查建图范围、节点数和边数。

## 研发诊断与工具

### [前端项目诊断](/guide/state-machines) · `frontend-diagnostics`

- **入口与依赖**　顶栏「代码诊断」。需要 Oxlint 和可用的 TypeScript 或 Vue 类型检查器。
- **权限与联网**　本地读取源码和项目配置，诊断缓存放在工作树外。正常检查无需联网。
- **最短验收**　`shadow-check --fresh --strict --json` 核对项目诊断是否完整，再看错误数。

### [Flutter / Dart 调试](/plugins/flutter-dart) · `flutter-dart`

- **入口与依赖**　「插件 → Flutter / Dart 调试 → 配置」。需要 Flutter SDK、Dart MCP 和可用设备。
- **权限与联网**　读取本机设备和已选 VM Service 会话。连接本机调试端口，安装或更新 SDK 时可能联网。
- **最短验收**　`shadow-check plugin flutter-dart devices --json` 查找目标设备 ID。

### [DBHub](/plugins/dbhub) · `dbhub`

- **入口与依赖**　「插件 → DBHub → 配置」。需要 Node.js、`npx`、DBHub 运行时及数据库连接串。
- **权限与联网**　只查对象名称等元数据。体检不连接数据库，探查远程库时访问目标服务，本地 SQLite 可离线使用。
- **最短验收**　`shadow-check plugin dbhub schema --json` 核对表名和截断标记。

### [Web / Electron 验证](/plugins/web-electron-verify) · `web-electron-verify`

- **入口与依赖**　「插件 → Web / Electron 验证 → 配置」。需要已开启 CDP 的应用，以及 Playwright CLI 或 Chrome DevTools MCP。
- **权限与联网**　通过调试端口附着已有页面，可采集截图、页面结构和日志。只向自己控制的 CDP 地址发起连接。
- **最短验收**　`shadow-check plugin web-electron-verify attach-check --json` 核对采集后端和目标页面来源。

## 研发运维与安全

### [Sentry Observability](/plugins/sentry) · `sentry-observability`

- **入口与依赖**　「插件 → Sentry Observability → 配置」。需要自建 Sentry 地址、组织和项目标识、只读 Token。
- **权限与联网**　体检和查询都会访问 Sentry。读取异常与最新事件，未解决异常的摘要可缓存在本机。
- **最短验收**　`shadow-check plugin sentry-observability list_issues --json` 核对未解决异常列表。

### [端口雷达](/plugins/port-radar) · `port-radar`

- **入口与依赖**　顶栏「端口雷达」。Windows 使用 `netstat`，macOS 和 Linux 使用 `lsof`。
- **权限与联网**　扫描本机 TCP 监听信息，无需联网。「结束进程」另需系统权限，会影响运行中的应用。
- **最短验收**　`shadow-check ports list` 核对已知服务的端口与 PID。

### [Git 安全](/guide/modules) · `git-safety`

- **入口与依赖**　「概览」中的安全快照入口和「设置 → Git 安全」。需要 Git 和本地仓库。
- **权限与联网**　本地读取工作树。文件锁写入影子目录，快照写入独立的 `refs/quiteer-snapshots/*` 引用，无需访问远端。
- **最短验收**　`shadow-check overlaps --strict` 检查工作树数量、重叠文件及扫描警告。

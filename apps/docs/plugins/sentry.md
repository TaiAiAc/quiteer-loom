---
description: 配置自建 Sentry 的只读访问，按环境筛查未解决异常，复制最新事件现场包，并核对版本引入的异常。
---

# Sentry 异常排查与发版回归

上线后发现报错，先确认受影响的项目和环境，再区分「这个版本出现过」与「这个版本首次引入」。`sentry-observability` 通过 GET 请求访问自建 Sentry，支持查询、复制排障现场包和发版检查，不会修改 Issue 状态。

## 连接自建 Sentry

在目标工作区打开「插件 → 研发运维与安全 → Sentry Observability → 配置」。

| 配置项 | 怎么填 |
| --- | --- |
| `baseUrl` | 实例根地址，推荐使用 HTTPS，例如 `https://sentry.example.org`。插件自行追加 `/api/0/`。 |
| `orgSlug` | 组织标识，例如 `engineering`。 |
| `projectSlug` | 一个或多个项目标识，例如 `frontend,api`，用英文逗号分隔。 |
| `authToken` | 只读 Token，需能查看目标项目、Issue 和事件。也可以在启动工作区守护进程前设置 `SENTRY_AUTH_TOKEN`。已保存的 Token 优先。 |
| `environment` | 可选的默认环境，例如 `production`。留空时不限定环境。 |

保存后运行「环境体检」，检查「Sentry 鉴权与项目读取」是否通过，再启用插件。体检会联网验证身份并逐个检查项目。首次执行 Issue 查询还要确认账号有事件读取权限。

如需从 CLI 保存 Token，将凭据管理器的输出通过标准输入传给 `shadow-check plugin config set sentry-observability --key authToken --stdin --json`。避免把 Token 放入 URL、命令参数或工单。

## 拉取未解决异常

在详情页点「拉取异常」。首次打开时展示的列表可能来自本机最近一次未解决异常查询，核对线上情况时请主动拉取。也可在目标项目根目录执行只读查询，按实际环境替换 `production`。

```sh
shadow-check plugin sentry-observability list_issues --status unresolved --environment production --sort freq --json
```

核对 `result.issues` 中的 `project`、`id`、`count`、`userCount` 与 `lastSeen`。`--sort` 可选 `freq`（次数）、`user`（影响用户数）、`date`（最近出现时间，默认）。空列表仅说明当前范围内没有匹配项。

## 复制 AI 排障现场包

在指定异常旁点「复制 AI 排障现场包」。CLI 使用上一步返回的数字 `id`，例如 `123`。

```sh
shadow-check plugin sentry-observability get_crash_packet --issue-id 123 --json
```

插件先核对 Issue 所属项目，再读取**该 Issue 的最新事件**，返回结构化的 `packet` 和可复制的 `markdown`。先核对事件 ID、版本、操作系统和运行时，再看异常栈、可用的源码上下文与最近至多 20 条面包屑。列表中的环境筛选不会限定这次最新事件查询。

::: warning 分享前检查原始内容
复制只把 Markdown 放到剪贴板。异常消息、代码片段和面包屑可能包含个人或业务信息，发给 Agent 或贴入工单前请审阅并脱敏。
:::

## 核对发版回归

在「发版回归检查」中填写 Sentry 实际记录的 Release，点「检查回归」。以下命令用 `v1.2.3` 举例。

```sh
shadow-check plugin sentry-observability release_regressions --release v1.2.3 --environment production --json
```

- `release_regressions` 筛选 `firstRelease` 等于该版本且仍未解决的异常。
- `list_issues --release v1.2.3` 按发生版本过滤，可能包含更早版本已经出现的异常。

因此，回归检查返回空列表时，若还需确认旧问题是否持续发生，请再查一次该版本的 Issue 列表。

## MCP 对照与排障

| 工具 | 主要参数 |
| --- | --- |
| `sentry-observability_list_issues` | 可选 `status`、`sort`、`environment`、`release` |
| `sentry-observability_get_crash_packet` | `issueId`，数字组成的字符串 |
| `sentry-observability_release_regressions` | 必填 `release`，可选 `environment` |

体检出现 HTTP 401 时核对 Token，403 时检查项目访问范围，404 时检查根地址与组织、项目标识。若体检通过但客户端看不到工具，请分别检查[工作区启用、运行健康与配置同步](/plugins/)。

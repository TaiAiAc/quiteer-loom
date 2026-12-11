# Sentry Observability

在插件中心打开「研发运维与安全 → Sentry Observability」，填写自建 Sentry 根地址、组织标识和项目标识。多个项目使用英文逗号分隔。填写只读 Token，或在启动工作区守护进程前设置 `SENTRY_AUTH_TOKEN`。运行 Doctor 检查鉴权和每个项目的读取权限，然后启用插件。

CLI 与桌面共用工作区配置。以下命令在目标项目中运行，也可传入 `--project <目录>`。

```sh
loom plugin config set sentry-observability --key baseUrl --value https://sentry.example.org
loom plugin config set sentry-observability --key orgSlug --value engineering
loom plugin config set sentry-observability --key projectSlug --value frontend,api
loom plugin doctor sentry-observability --json
loom plugin enable sentry-observability --json
loom plugin sentry-observability list_issues --status unresolved --environment production --sort freq --json
loom plugin sentry-observability get_crash_packet --issue-id 123 --json
loom plugin sentry-observability release_regressions --release v1.2.3 --json
```

持久化 Token 时，通过标准输入传给 `loom plugin config set sentry-observability --key authToken --stdin`。Issue 查询支持 `--sort freq|date|user` 和 `--release`。发版检查按首次出现的版本筛选，每次查询遍历配置项目中的结果页。现场包包含最新事件的结构化数据和可复制的 Markdown。

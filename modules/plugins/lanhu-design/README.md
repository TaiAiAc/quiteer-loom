# 蓝湖原型插件

Loom v0.4.0 的内置 `workspace-page` 插件 `lanhu-design`。已有「资料源 → 蓝湖原型」页面及 `shadow-check sources catalog <alias> …` 是目录同步、选页、后台队列和失败页重试的入口。普通 `pull_source` 从本地快照读取，明确刷新才访问蓝湖。

- 可继续使用桌面端已保存的蓝湖会话。工作区插件配置也支持 `cookie`（Cookie 请求头的内容）或 `token` 与 `tokenCookieName`（部署使用该 Token 的 Cookie 名）。显式凭据仅用于所登记的 HTTPS 来源。状态和体检输出会遮蔽密钥。
- `loom plugin doctor lanhu-design --json` 检查配置、缓存写入和蓝湖冷却窗口。公开原型在无凭据时仍可读取，体检会给出提示。
- `loom plugin status --json` 显示插件缓存大小和最近调用；`loom plugin logs lanhu-design --tail 100 --json` 读取滚动运行日志；`loom plugin recover lanhu-design --json` 解除插件熔断。
- 页面正文与 PNG 归档于工作区影子目录的 `plugins/lanhu-design/snapshots/`。首次访问或查看缓存状态时，旧的 `lanhu-snapshots/` 会搬迁至此。`loom plugin cache clear lanhu-design --json` 清除快照和截图。应用会在队列结束后允许清除缓存。账号会话和服务端限流记录分别保留。

只打包工具链时，已有原型读取与目录操作继续工作。插件凭据配置、体检和熔断记录随插件适配器提供。

已确认的 Axure 空白页以 0 字计入已同步并在缓存预览中标明。页面数据加载失败或无法验证的空结果进入重试。刷新得到空白结果时，已有的有效正文和截图会保留。

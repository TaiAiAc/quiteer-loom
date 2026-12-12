---
description: 在 Quiteer Loom v0.4.0 登记接口定义和业务说明，管理站点登录，用别名和问题定位原文章节。
---

# 查询项目的接口文档和自定义场景

在工作区登记链接后，Agent 可以按别名或业务问题找到对应的接口定义和规则。接口文档与自定义场景都使用内置的只读文档读取器 `builtin-document`，无需额外启用市场插件。

## 选对来源类型

| 想查的内容 | 桌面入口 | 示例别名 |
| --- | --- | --- |
| 接口路径、请求参数、响应结构 | 设置 → 接口文档 | `orders-api` |
| 退款期限、审核条件、售后流程 | 设置 → 其他资料源 → 添加链接，类型选「自定义场景」 | `refund-policy` |

在顶栏核对工作区，点「+ 添加链接」，填写名称、完整的 HTTP 或 HTTPS 链接和短别名。在「什么时候用它」写明业务词，例如「申请退款后的审核期限和驳回条件」。保存后在「已登记链接」核对别名与版本。

「其他资料源」里的「自定义」和「MasterGo」依赖对应的外部来源插件。要直接读业务说明网页，请选择**自定义场景**。不要把账号、密码、访问令牌或 API 密钥写进链接。

也可在已连接守护进程的项目目录登记。先把示例网址换成可访问的实际地址。

```sh
shadow-check sources add api-doc orders-api https://docs.example.org/orders/openapi.json v1 "订单退款接口"
shadow-check sources add scenario refund-policy https://docs.example.org/refunds v1 "退款审核期限和驳回条件"
shadow-check sources --project . --strict
```

## 试读与站点登录

1. 选中已登记的链接，点「试读 / 登录 → 试读文档」。公开 HTML、纯文本、Markdown 和 OpenAPI JSON/YAML 通常可以直接读取。若只能读到加载提示，优先登记具体章节或 OpenAPI 定义链接。
2. 动态页面、Swagger UI 和交互式登录需要本机的 Chrome、Chromium 或 Edge。若 Loom 找不到浏览器，可将 `QUITEER_BROWSER_PATH` 设为浏览器可执行文件路径，再重启守护进程。
3. 私有站点点「登录此站点」，在独立浏览器里完成登录并保持窗口打开。回到 Loom 点「完成登录」。试读通过后，Loom 将当前站点的 Cookie 和本地存储保存在项目影子目录的 `document-sessions/` 下。

CLI 可用 `shadow-check sources login orders-api start` 打开登录窗口，登录后执行 `shadow-check sources login orders-api finish`，用 `shadow-check sources login orders-api status` 查看保存状态。窗口关闭或超时后需重新开始。点「清除登录」或执行 `shadow-check sources login orders-api forget` 会清除此工作区内同源文档链接共用的会话。

## 让 Agent 按问题引用原文

```sh
shadow-check pull "查一下订单退款接口需要哪些参数" --project . --strict
shadow-check pull refund-policy --project . --strict
```

MCP 先用 `list_sources` 查看登记信息，再用 `pull_source` 读取本次内容。遇到多个匹配项，按别名选定来源，保留原问题便于定位章节。

```json
{
  "query": "orders-api",
  "question": "订单退款接口需要哪些参数？请列出必填项并引用接口定义链接。"
}
```

追问时重新读取，核对返回的来源、时间和章节网址。遇到权限错误就检查账号与站点授权。若文档超过 4 MiB，改用范围更小的定义文件或具体页面。

## 蓝湖原型

蓝湖有独立的目录、勾选和快照流程。普通查询使用已有快照，需要联网更新时明确提出拉取或刷新。请按[蓝湖原型插件指南](/plugins/lanhu)完成登录、选页和重试。

[飞书表格插件](/guide/harness-workflow) · [实时读取登记来源](/guide/harness-startup#harness-每次读取登记链接)

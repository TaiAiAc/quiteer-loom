# 查询项目的接口文档和自定义场景

1. 在「插件与任务包 → 工作区可用来源」选好项目，点击「添加链接」。选择「接口文档」并填写名称、网址。选择「自定义场景」时，在「什么时候用它」写入业务词，例如「查询退款期限和售后政策」。
2. 点该来源的「试读 / 登录」检查正文。公开 HTML、文本和 OpenAPI JSON/YAML 可以直接读取。Swagger UI、动态页面和登录需要本机安装 Chrome、Chromium 或 Edge，也可通过环境变量 `QUITEER_BROWSER_PATH` 指定浏览器并重启守护进程。
3. 私有站点点「登录此站点」，在独立窗口完成账号或 SSO 登录。保持窗口打开，回 Loom 点「完成登录」。试读成功后，本站的 Cookie 与本地存储会话保存在当前项目的影子目录。过期后可重新登录。「清除登录」影响本工作区内同一站点的链接。
4. 对已接入的 Harness 说「查一下订单退款接口需要哪些参数」。它可通过 `list_sources` 查看本项目的来源和用途，再用 `pull_source` 读取正文、接口定义和章节网址。如果有两份同样匹配的文档，按名称确认即可。选定别名后，仍可传 `question` 指定需要的章节。

CLI 在已连接的项目中同样可用。将示例地址换成实际接口定义的网址。

```sh
shadow-check sources add api-doc orders https://docs.example.org/orders/openapi.json v1 "订单退款接口"
shadow-check pull "查一下订单退款接口需要哪些参数"
shadow-check sources login orders start
shadow-check sources login orders finish
shadow-check sources login orders status
```

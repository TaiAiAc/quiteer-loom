# 查询项目的接口文档和自定义场景

1. 先在侧栏选好当前工作区。打开「资料源 → 接口文档」，点击「添加链接」，填写名称和网址。自定义场景在「资料源 → 其他」中添加，在「什么时候用它」写入业务词，例如「查询退款期限和售后政策」。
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

## 蓝湖原型

在「资料源 → 蓝湖」点击「添加链接」，粘贴分享地址，保留地址中 `#` 后的页面定位。在「什么时候用它」填写业务词，例如“退款审核期限”。选择「试读 / 登录」，点击「同步目录」，勾选页面，再点「拉取所选」并核对原型里一段你认识的文字。私有页面在独立浏览器中完成登录后，回到 Loom 点「完成登录」。需要本机已安装 Chrome、Chromium 或 Edge。

在 Harness 中问“查看原型文档的页面目录”，再用目录里的页面名提问，例如“退款确认页的审核期限是多久”。普通问题只读取最近成功保存的快照，结果附上次拉取时间。明确说“拉取蓝湖退款确认页”或手动同步目录或拉取所选页面时才会联网。默认跳过已有正文的页面。要重新读取已缓存的页面，选择「刷新所选页面」，或运行 `shadow-check sources catalog <别名> refresh <页面URL> --project .`。刷新同样遵守拉取间隔。其余页面在后台逐页拉取并保存，取消可停止后续页面。每份原型的目录同步与正文拉取分别有 10 分钟间隔。其他项目正占用本机拉取通道时会立即提示未入队，可稍后重试。遇到 429 按服务端指定的时间退避，缺少指示时至少等 30 分钟。读取范围取决于分享者发布的内容；只有图片、空画布或导航工具栏时，试读会提示无法取得正文。若同名页面出现在不同分组，请提供目录路径。自托管蓝湖支持与登记链接同源的原型资源。

CLI 也可以试读和管理会话：

```sh
shadow-check sources add lanhu checkout '<蓝湖原型分享链接>' v1 '退款审核期限'
shadow-check sources login checkout start
shadow-check sources login checkout finish
shadow-check pull checkout --fresh
shadow-check pull checkout
```

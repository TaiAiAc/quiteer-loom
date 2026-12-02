# 与 Harness 配合与工作流转

Quiteer Loom 围绕你日常最核心的三条真实链路运转：**编码自动质检**、**外部 Bug/需求拉取与回填**、**人机双向工作区待办**。

## 链路一：编码质检与死循环刹车

1. Harness（如 Codex 执行 `apply_patch`，或 Claude Code 执行 `Edit/Write`）改完文件后，Hook 自动触发 `shadow-check --fresh --agent <name>`。
2. `shadow-check` 从 stdin 解析本次修改的文件列表，通过 Unix Socket 向守护进程查询聚合诊断。
3. **有错误时**：以退出码 `2` 输出极简文本（如 `# src/App.vue (1E)
42:8 [ts2322] ...`），不夹杂冗余 JSON 包装，Agent 直接按行列号修复。
4. **0 错误时**：静默放行（退出码 `0`）；若当前工作区存在未完成待办，则在输出末尾附带 1 行 `[Workspace Todos: N pending — run shadow-check todo or list_todos to review]`，提示 Agent 询问是否接着处理待办。
5. **死循环检测**：`TelemetryTracker` 持续统计同一文件/同类错误连续出现次数；当连续 `>= 3` 次未收敛时，驾驶舱标红预警，并可配合 `refs/quiteer-snapshots/*` 零侵入快照安全回退。

## 链路二：飞书 Bug 表拉取、分块与 Harness 自动回填

对应源码：`modules/toolchain/src/tools/sources-registry.ts`、`task-packet.ts` 与外部插件 `quiteer-plugin-feishu-tables`。

1. 在桌面端「插件与任务包」点击「绑定飞书」。插件复用电脑上的飞书 CLI，首次使用时可自动下载安装。按飞书提示完成个人账号授权，随后在工作区添加表格链接。
2. **自然语言触发拉取**：你在 Codex / 反重力里说「帮我拉一下飞书 Bug 表」，Agent 调 `pull_source`（或 `shadow-check pull feishu-bugs`）。
3. **版本隔离与图片去重**：插件拉取记录后，把业务迭代号（`releaseVersion`，如 `v2.4.0`）与拉取批次（`pullRev`，如 `r1/r2/r3`）严格分离；附件截图按 **SHA-256 去重**存入 `assets-pool/`，避免重复拉取膨胀磁盘。
4. **按需分块与自动回填**：你在桌面端勾选若干 Bug 生成任务块交给 Harness；Harness 修完后直接调用 `report_back_source` 把修复状态与备注写回飞书表格（界面刻意不提供人工批量回填按钮，避免打乱 Harness 节奏）。

## 链路三：工作区待办（区别于 AI 记忆）

对应源码：`modules/toolchain/src/tools/todos.ts`、`apps/desktop/src/components/TodoComposerModal.vue`。

- **为什么不是 AI 记忆**：待办是人类因 Harness 调度正忙而暂存的**显式任务实体**，严格按项目工作区隔离在 `todos.json`。
- **人类录入**：点击侧边栏「工作区待办」→「+ 新增待办」弹出独立 **Tiptap** 富文本弹窗，支持排版、P1/P2 等级、草稿自动保存（关窗/ESC 不丢，主栏可「继续草稿」），以及 `Ctrl/Cmd+V` 粘贴截图或拖拽图片（SHA-256 去重落盘 `assets-pool/`）。
- **被动提醒 + 主动查询**：0 报错空闲时由诊断响应被动带出待办计数；当你问「我还有什么没做 / 没忘什么吧」，Agent 调 `list_todos` / `shadow-check todo`，直接拿到纯文本摘要与每张截图的 `[img: <本地绝对路径>]`，多模态模型可直接读图开工。需要完整正文时，调用 `list_todos` 并传入 `{"includeDetails":true}`，可读取原始换行、富文本和附件信息。

## 查询项目的接口文档和自定义场景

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

## Harness 每次读取登记链接

Claude Code 和 Codex 接入后，`UserPromptSubmit` 会把识别到的查询直接发给 Loom。例如「查一下接口文档」会在本轮提问时读取来源，「再查一次」会在同一工作区、同一会话重新读取。更新已有接入时，请从接入页重新应用 Hooks，并在客户端中确认启用。其他 MCP 客户端可从工具清单发现当前工作区的名称、别名和用途。支持工具清单更新通知的客户端能收到会话中新增的链接。

`pull_source`、`get_task_packet`、飞书总结提示词，以及 CLI 的 `pull` 和 `task <id>` 都从登记的链接取数。回复带当次读取时间和来源别名。远端报错、授权过期或找不到登记链接时，会返回失败原因。桌面任务包的版本选择器仍可查阅本地历史和固定版本。

外部拉取插件在收到环境变量 `QUITEER_PULL_REQUEST_ID` 时应重新读取远端并发布新版本，然后单独在 stdout 输出 JSON，其中 `requestId` 为原请求编号，`taskId` 与 `version` 指向本次发布的任务包。日志写入 stderr。内置飞书插件已实现该协议。外部插件缺少有效回执时，Harness 会提示无法验证本次数据。

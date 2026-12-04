# 版本与升级

## v0.3.5

- 「资料源 → 飞书」可以只读预览、搜索和归档知识库或云文档。仅在飞书提示权限不足时重新授权。查询其他来源的 Wiki 或知识库时，Loom 会按已登记的名称和用途匹配。
- 「资料源 → 蓝湖」支持手动同步目录、勾选最多 30 页并拉取。普通查询直接读本地分页快照，空正文保留上次有效内容，遇到 429 后按服务端退避时间等待。

## v0.3.4

- 蓝湖原型支持放行官方 Axure 静态 OSS 清单与只读权限校验，自动解析完整多级页面目录，修复 `/sso/` 登录跳转与原型内密码框误判，认证失败不再锁定 10 分钟冷却并在完成登录后自动解锁。
- 桌面端自动识别旧版后台守护进程并热升级重启；文件监听忽略嵌套 `node_modules` 与隐藏缓存目录，修复 monorepo 守护进程卡顿。
- 飞书多维表格支持 `report_back_source` 批量更新（最多 500 条）与 305 秒 IPC 超时对齐，桌面接入页自动探测 `windows-mcp` / `chrome-devtools` 启动路径并安全合并 `~/.claude.json`。
- 桌面端拆分 Vite vendor 分包、统一 Tauri 核心模块导入并补充浏览器预览保护与 favicon。

## v0.3.3

- 桌面工作台在连接、同步和增量 Lint 期间显示忙碌状态。切换工作区时，选中标记跟随当前选择。开启系统「减少动态效果」后仍可通过文字和静态标记确认状态。
- 官网用一次待办查询展示 Agent、MCP 工具与守护进程之间的请求路径。文档调整了章节导航、命令复制和中文搜索，支持键盘和窄屏阅读。

## v0.3.2

- 桌面新增「资料源」，按飞书、蓝湖、接口文档和其他分类。各页跟随当前工作区，已有链接可直接使用。
- 蓝湖原型支持本地快照。点击「拉取最新」或明确要求 Harness 拉取时才访问远端，同一原型两次拉取至少间隔 10 分钟。
- Windows 精选 Skills 使用随包安装器。反重力调用在托管驾驶舱中有独立的来源统计。更新后重连 MCP，可用一次新调用核对归属。
- 修复离线写入返回成功和新旧守护进程读取来源的兼容问题，降低飞书附件归档与桌面首屏的资源用量。

安装包请从对应版本的发行页下载。[GitHub Releases](https://github.com/TaiAiAc/quiteer-loom/releases)

## v0.3.1

| 版本改动 | 用户可以怎样验收 | 变更记录 |
| --- | --- | --- |
| API 文档与自定义场景链接 | 在当前项目登记一个易认的别名，查接口时通过 Loom 找到它。需要登录的网页，先由用户在隔离浏览器完成登录，再核对抓到的正文 | [#53](https://github.com/TaiAiAc/quiteer-loom/pull/53) |
| 查询时重新拉取 | 先读一次、修改远端字段，再问相同问题。查看第二次调用和字段新值。远端不可用时应明确报错。支持提交提示 Hook 的客户端能在提示阶段触发；仅支持 MCP 的客户端仍需实际调用工具 | [#56](https://github.com/TaiAiAc/quiteer-loom/pull/56) |
| DeepSeek Harness | 用 `shadow-check setup deepseek` 生成项目启动命令，在 DSH 中调用 `mcp__loom__list_todos` 核对编号 | [#55](https://github.com/TaiAiAc/quiteer-loom/pull/55) |
| 移除格式化能力 | 在 v0.3.1 中核对 MCP 工具列表和命令帮助；项目的格式化流程可继续使用项目自己的工具 | [#54](https://github.com/TaiAiAc/quiteer-loom/pull/54) |
| Harness 自动接入和开关 | 打开工作台后看「接入 AI 工具」。关闭开关，在已连接的托管会话中再次列工具；重新开启，验证当前项目恢复。部分客户端首次需要重载或确认信任 | [#59](https://github.com/TaiAiAc/quiteer-loom/pull/59) |
| 工作台更新 | 新版提示出现后可以稍后处理。点击下载并完成签名验证后，保存编辑内容，再点「重启更新」 | [#60](https://github.com/TaiAiAc/quiteer-loom/pull/60) |

## 桌面更新器的状态

![发现新版本后等待用户点击下载；失败可以重试，签名校验通过后还需要用户点击重启更新。](../media/update-states.svg)

首次从 v0.3.0 升级需要手动安装一次带更新器的正式包。签名验证同时约束内容和版本。当前运行的客户端还必须内置与发布方匹配的公钥，因此开发构建和正式签名包可能显示不同的更新入口。

## 在 v0.3.1 中验证「查一下接口文档」

用你有权访问的测试文档替换示例地址。登记时写明别名和用途，下一次询问可以只描述任务。下面的 `v1` 是用户登记的标签。

```sh
shadow-check sources add api-doc billing "https://docs.example.com/billing/openapi.json" v1 "开票与退款" --project .
shadow-check sources --project .
shadow-check pull billing --project . --strict
```

若来源要求网页登录，执行 `shadow-check sources login billing start`，在打开的浏览器完成验证，再执行 `shadow-check sources login billing finish`。用 `status` 检查保存的会话，`forget` 可清除此来源的登录状态。请在登记该来源的同一个项目中执行。

把测试文档的退款时限改成一个新的、容易核对的数值，向 Agent 问两次同一个问题。观察第二次工具调用的结果并核对远端新值。再临时令这个测试来源不可用，预期得到读取失败。这样可以验证成功更新和读取失败两条路径，而不依赖模型措辞判断新鲜度。

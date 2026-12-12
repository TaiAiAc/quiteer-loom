---
description: 在 Quiteer Loom v0.4.0 启用飞书表格插件，选择子表和视图，保存任务包并核对历史批次及远端回填范围。
---

# 飞书表格插件

<span id="从飞书链接到可读的任务包"></span>

把验收清单交给 Agent 时，给它**工作区、表格别名和记录 ID**。例如，先登记一张名为 `login-qa` 的多维表格，再让 Agent 按记录 ID 查验收条件。需要交接时，另外记下这次拉取的批次。

## 登记来源并验证账号

1. 在顶栏选中目标工作区。打开「插件 → 协作与资料源」，找到「飞书表格汇聚」并确认已启用。顶栏会出现「飞书表格」，窗口较窄时可从「更多」进入。
2. 在「飞书表格 → 多维表格」点「绑定飞书」。首次使用时，Loom 会检测并按需安装官方飞书 CLI。按飞书提示选择应用并授权个人账号，返回后核对绑定姓名。
3. 点「+ 添加链接」，粘贴完整分享链接，填写链接名称、短别名和可选的业务版本，点「保存链接」。在来源下拉框选表，或点「已登记链接」里的「查看 / 管理」。
4. 搜索一条已知记录，对照原表核对编号和字段。如果登录成功却看不到表，检查**当前账号或自建应用**能否访问目标表、知识库和附件。修改原表还需相应写权限。

| 链接指向 | 选取范围 | 交接时记下 |
| --- | --- | --- |
| 多维表格 | 保留 `table` 指定子表，保留 `view` 指定视图。省略子表时取返回的第一张表 | 记录 ID 和验收字段 |
| 电子表格 | 保留 `sheet` 指定工作表，省略时取第一张。首行作表头 | 工作表、行号和能识别该行的业务字段 |
| 知识库页面 | 按链接解析实际的表格或文档。云文档支持阅读和归档 | 页面链接和章节 |

工作区的 `AUTH_MODE` 默认是 `auto`。已为工作区填写用户令牌或自建应用凭据时，优先使用这些凭据。未填写时，优先复用已登录的飞书 CLI。需要指定身份时，打开「插件详情 → 配置与环境变量」，在「授权模式」填写 `lark-cli`、`self-built` 或 `oauth`，再点「保存配置」。自建应用需配置 App ID 和 App Secret。飞书任务 v2 使用个人授权，和表格记录分开管理。

## 把「读取」和「拉取」说清楚

- **看当前表格**。点「立即同步」刷新记录列表。表格中的搜索只筛选当前显示的记录。
- **保存一批资料**。在记录详情点「生成来源任务包」，按已登记的链接范围拉取，结果包含本版摘要、条目和可归档的附件。选中单条记录不会把任务包限定为这一条。云文档对应「生成 Agent 任务包」。
- **让 Agent 查询最新内容**。先用 MCP `list_sources` 确认别名，再用 `pull_source` 读取。每次追问都会重新请求飞书。核对本次读取时间和批次，失败时直接说明原因。

在项目目录运行以下命令。将 `login-qa` 换成已登记的短别名。最后一条会访问飞书并生成新批次。

```sh
shadow-check plugin doctor quiteer-plugin-feishu-tables --project . --json
shadow-check feishu status
shadow-check sources --project . --strict
shadow-check pull login-qa --project . --strict
```

也可用 `shadow-check plugin enable quiteer-plugin-feishu-tables --project . --json` 启用插件。体检通过后，仍需通过实际拉取核实目标表权限。

![从表格别名发起拉取，成功后查阅任务包索引，失败时查看错误。](../media/source-flow.svg)

## 查阅历史批次并交接

业务版本由你登记，例如 `v1`。拉取批次由 Loom 递增，例如 `r3`。默认保留近期 5 版，固定的旧版额外保留。用 `shadow-check status --project .` 查看项目哈希，默认归档位置如下。

```text
~/.cache/shadow-toolchain/<项目哈希>/plugins/quiteer-plugin-feishu-tables/tasks/<任务ID>/
├── index.json
└── r3/
    ├── task.md
    └── summary.txt
```

登记来源未另设任务 ID 时，`login-qa` 对应 `LOGIN-QA`。按 `index.json` 查批次和生成时间，打开对应目录的 `task.md` 查当时的字段。MCP `manage_task_version` 支持 `pin` 和 `unpin`，清理或删除旧版需显式确认。**清空飞书插件缓存会移除其中的归档和附件**，固定版本也应提前单独备份。

`shadow-check task` 不带参数时列出登记来源。传入已关联的任务 ID 或别名时，它和 MCP `get_task_packet` 都会重新拉取。后者的兼容参数 `version` 不能用来指定历史批次。

::: tip 交接示例
在当前工作区拉取 `login-qa`，核对记录 `recExample` 的验收字段。上次验收依据为业务版本 `v1`、批次 `r3`。请列出当前验收条件和待验证项，暂不修改原表。
:::

## 何时会改动飞书原表

「保存到飞书」、删除记录和 MCP `report_back_source` 会写入远端。执行前确认账号、表格、目标记录、字段和值。

- **多维表格**用 `recordId` 回填 `status` 或 `note`，默认列名为「状态」和「备注」。同表批量回填用 `records`，每批最多 500 条，记录 ID 不得重复。超时或缺少回执时，先查原表再决定是否重试。
- **电子表格**按实际行号定位。编辑前刷新并核对行内容，CLI 修改需使用 `list` 返回的 `stamp`。多维表格的批量回填方式不适用于电子表格。
- **知识库文档**仅支持读取和归档。拉取、固定批次和清理本地版本都不会回写原文档。

[按来源查询与核对结果](/guide/harness-startup#harness-每次读取登记链接) · [飞书表格插件源码](https://github.com/TaiAiAc/quiteer-loom/tree/main/modules/plugins/feishu-tables)

# 飞书表格插件

Quiteer Loom 桌面安装包随附表格插件。首次点击「绑定飞书」时，插件会查找电脑上兼容的 `lark-cli`。缺少时，安装脚本下载固定版本的官方程序、核对 SHA-256，然后安装到当前用户的 `~/.config/quiteer-loom/tools/lark-cli/`。再次使用会复用本机程序。打开工作台或查看连接状态不会触发安装。

## 在桌面绑定账号

1. 打开「接入 → 插件与任务包」，点击「绑定飞书」。
2. 首次配置应用时，用飞书扫码或打开授权页，按页面提示确认。已有应用配置会直接进入个人账号授权。企业限制应用或表格权限时，需要由有权限的成员批准。
3. 在飞书确认个人账号授权，返回工作台查看绑定的姓名。登录信息由官方 CLI 保存在用户电脑上，并按授权续期。可以在此重新授权或退出。

普通绑定无需填写 App ID、App Secret，也无需手动安装 Node 或 npm。已有 CLI 配置会被复用，首次配置位于 `~/.config/quiteer-loom/lark-cli/`。退出会注销所用的 CLI 个人会话。

在同一页的「飞书 CLI」一栏，可以单独安装工具，也可以点击「卸载飞书 CLI」并确认。卸载后保留登录配置和已拉取的表格版本。重新安装后，工作台会检测原账号的授权状态。若想注销账号，请先点击「退出登录」。

工作台可以卸载自己安装的副本，也可以调用原来的 npm 卸载经验证的全局安装。全局卸载也会影响其他使用该副本的程序。对于其他来源，界面会显示安装位置，便于通过原安装工具移除。操作完成后可点「重新检测」查看当前可用的副本。

## 拉取、编辑与总结

选择工作区，点击「添加链接」并粘贴多维表格、电子表格或指向表格的知识库链接。用链接中的 `table`、`view` 或 `sheet` 可以指定目标子表和视图。

- 「拉取表格」保存一个本地版本。每一版都有记录、可下载的附件和本版摘要。可以切换历史版本、固定关键版本、清理旧版。默认保留近期 5 版，固定的历史版本会额外保留。任务包位于项目的影子缓存目录。
- 「管理记录」可以查找、新增、修改和删除原表记录。删除前会再次确认。电子表格将首行视为表头，编辑前会核对行位置和内容。多维表格的文本、数值、选项、日期和复选框可以直接编辑，公式和附件等字段可以查看。
- 「本版摘要」在本地提取状态分布和重点条目。连续拉取同一多维表格时还会统计记录增减和变动。点击「复制给 AI 总结此版的指令」，在已接入此工作区的 AI 助手中粘贴，可按所选版本生成分析。支持 MCP 提示词的客户端也可直接使用 `summarize_feishu_table`。

## 命令行

桌面与 `shadow-check feishu` 使用同一插件和登录状态。也可以用 `shadow-daemon feishu` 执行以下操作。

```sh
shadow-check feishu status
shadow-check feishu install
shadow-check feishu login
shadow-check feishu list --url "<飞书表格链接>"
shadow-check feishu create --url "<多维表格链接>" --fields '{"名称":"待核对"}'
shadow-check feishu update --url "<多维表格链接>" --record-id "<记录 ID>" --fields '{"状态":"已完成"}'
shadow-check feishu delete --url "<多维表格链接>" --record-id "<记录 ID>" --yes
shadow-check feishu pull --url "<飞书表格链接>" --project "<工作区路径>" --task-id SPRINT
shadow-check feishu logout
shadow-check feishu uninstall --yes
```

对电子表格使用列字母、实际行号和 `list` 返回的 `stamp`。也可用 `--input -` 从标准输入提供 JSON。多维表格状态回填可用 `shadow-check feishu report-back`。已保存的来源可用 `shadow-check pull <别名>` 或 MCP 的 `pull_source` 拉取。MCP `get_task_packet` 支持 `taskId` 和可选的 `version`，`manage_task_version` 支持固定、取消固定和清理。

显式指定 `shadow-check feishu login --mode self-built` 或 `--mode oauth` 可使用原有的自建应用认证方式，应用凭据可通过 `QUITEER_FEISHU_APP_ID` 和 `QUITEER_FEISHU_APP_SECRET` 提供。自管 OAuth 应用使用 `http://127.0.0.1:41928/feishu/callback` 回调。

### 操作历史

在「工作区 → 操作记录」或 `shadow-check history list` 中可以按操作、项目和结果查询。表格记录变更支持预览与恢复，可恢复字段取决于原表的当前结构和账号权限。恢复已删除的多维表格记录会生成新的记录 ID，电子表格行追加到末尾。清理过的任务包可以恢复为新的固定版本，包含归档的摘要与附件。导出的清单只包含操作元数据。

### 回填状态和备注

MCP 工具 `report_back_source` 支持按 `recordId` 单条回填，也可一次提交同一多维表格的多条记录。每条记录至少提供 `status` 或 `note`，自定义列名 `statusField`、`noteField` 对整批生效。

```json
{
  "query": "feishu-bugs",
  "records": [
    { "recordId": "recA", "status": "复测", "note": "已修复顶栏图标" },
    { "recordId": "recB", "note": "已补充回归测试" }
  ]
}
```

CLI 使用 `shadow-check feishu report-back --url <表格链接> --input -`，从标准输入读取仅含 `records` 的 JSON 对象。每批最多 500 条记录，只提交一次写请求。IPC 等待超时后，daemon 仍可能完成写入，请按记录 ID 核对原表再重试。

## v0.4.0 插件管理

```sh
loom plugin list --json
loom plugin doctor quiteer-plugin-feishu-tables --json
loom plugin status --json
loom plugin cache clear quiteer-plugin-feishu-tables --json
```

授权模式默认是 `auto`，继续复用现有飞书授权。工作区可通过 `loom plugin config set` 设置 `AUTH_MODE` 为 `lark-cli`、`self-built` 或 `oauth`。配置 `FEISHU_USER_TOKEN` 可直接使用个人凭据。自建应用使用 `FEISHU_APP_ID` 和 `FEISHU_APP_SECRET`。插件市场的配置响应会遮蔽这些凭据。Task v2 需要个人授权。

新拉取的任务包、附件池和版本恢复副本保存在 `~/.cache/shadow-toolchain/<project-hash>/plugins/quiteer-plugin-feishu-tables/`。已有任务包可继续查看，再次拉取时连同版本记录一起迁入。清缓存会移除插件目录内的任务包、附件和版本恢复副本，工作区凭据仍可用于再次拉取。

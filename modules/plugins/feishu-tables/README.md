# quiteer-plugin-feishu-tables（飞书表格汇聚独立插件）

**Quiteer Loom** 的独立外部插件（零第三方 npm 依赖，随桌面安装包分发、零侵入宿主仓库），支持拉取**飞书多维表格（Bitable）**与**飞书电子表格（Sheets）**，自动下载需鉴权的截图附件到项目级 SHA-256 去重池，并生成版本化的 Agent 友好任务包。

## 桌面端与 Harness

桌面安装包随附飞书表格插件。首次使用 OAuth 时，在飞书开放平台发布可供目标用户使用的自建应用，并登记回调地址 `http://127.0.0.1:41928/feishu/callback`。在启动 Quiteer Loom 的环境中设置 `QUITEER_FEISHU_APP_ID` 和 `QUITEER_FEISHU_APP_SECRET`。

默认授权范围为 `bitable:app:readonly sheets:spreadsheet:readonly drive:drive:readonly offline_access`，分别用于读取多维表格、读取电子表格、下载附件和续期。管理员可通过 `QUITEER_FEISHU_SCOPES` 指定已为应用开通的范围。要自动续期，需在应用中开通并在授权时请求 `offline_access`。飞书账号也需要有目标表格的访问权限。

在「工作区配置」点击「飞书扫码登录」，在浏览器完成授权。选择工作区，添加 `/base/` 多维表格或 `/sheets/` 电子表格链接，再点击该链接旁的「拉取表格」。结果在「插件与任务包」中查看。

命令行可用 `shadow-check feishu login`、`shadow-check feishu status` 和 `shadow-check feishu logout` 管理同一登录会话。使用 `shadow-check pull <别名>` 或 MCP 的 `pull_source` 从已注册的来源拉表。

独立安装时，将插件目录复制到 `~/.config/quiteer-loom/plugins/quiteer-plugin-feishu-tables/`，再到「插件与任务包」刷新列表。

## 1. 配置鉴权（双模式可选，默认自建应用）

* **模式 A（默认）：飞书自建应用（推荐，免重复登录）**
  ```bash
  node ~/.config/quiteer-loom/plugins/quiteer-plugin-feishu-tables/src/cli.mjs login \
    --mode self-built --app-id cli_xxx --app-secret xxx
  ```
* **模式 B（可选）：个人账号 OAuth 网页授权（带自动续期）**
  ```bash
  node ~/.config/quiteer-loom/plugins/quiteer-plugin-feishu-tables/src/cli.mjs login \
    --mode oauth --app-id cli_xxx --app-secret xxx
  ```

所有凭据仅以 `0600` 权限保存在 `~/.config/quiteer-loom/secrets/feishu-session.json`，绝不暴露给 Agent 或写入宿主仓库。

## 2. 一键拉取并汇总为版本化任务包

```bash
node ~/.config/quiteer-loom/plugins/quiteer-plugin-feishu-tables/src/cli.mjs pull \
  --url "https://your-org.feishu.cn/base/appXXXX?table=tblYYYY" \
  --project "/path/to/your-vue-desktop-app" \
  --task-id "SPRINT-BUGS"
```

每次拉取自动递增版本号（`v1` → `v2` → `v3`），默认保留最近 **5 个版本**并自动去重截图；随后在 Quiteer Loom 桌面端即可切换版本、固定关键版本或一键复制派发给 Codex / 反重力（`shadow-check task SPRINT-BUGS`）。

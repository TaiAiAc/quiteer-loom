# quiteer-plugin-feishu-tables（飞书表格汇聚独立插件）

**Quiteer Loom** 的独立外部插件（零第三方 npm 依赖，不预置、不污染主程序与宿主仓库），支持拉取**飞书多维表格（Bitable）**与**飞书电子表格（Sheets）**，自动下载需鉴权的截图附件到项目级 SHA-256 去重池，并生成版本化的 Agent 友好任务包。

## 安装方式（即插即用）

```bash
mkdir -p ~/.config/quiteer-loom/plugins
cp -r quiteer-plugin-feishu-tables ~/.config/quiteer-loom/plugins/
```

打开 Quiteer Loom「插件与任务包」页点击「重新发现」即可识别。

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

所有凭据仅以 `0600` 权限保存在 `~/.config/quiteer-loom/secrets/quiteer-plugin-feishu-tables.json`，绝不暴露给 Agent 或写入宿主仓库。

## 2. 一键拉取并汇总为版本化任务包

```bash
node ~/.config/quiteer-loom/plugins/quiteer-plugin-feishu-tables/src/cli.mjs pull \
  --url "https://your-org.feishu.cn/base/appXXXX?table=tblYYYY" \
  --project "/path/to/your-vue-desktop-app" \
  --task-id "SPRINT-BUGS"
```

每次拉取自动递增版本号（`v1` → `v2` → `v3`），默认保留最近 **5 个版本**并自动去重截图；随后在 Quiteer Loom 桌面端即可切换版本、固定关键版本或一键复制派发给 Codex / 反重力（`shadow-check task SPRINT-BUGS`）。

# Quiteer Loom 外部业务插件接入规范（Plugin SDK v0.1）

插件市场使用 [Loom 插件市场协议 v1](./plugin-market.md)。本页描述既有来源插件和任务包的兼容契约。

Quiteer Loom 核心保持**零业务耦合、零预置第三方厂商**。你可以将飞书 Bug 表、MasterGo 设计图、蓝湖原型等数据源做成独立外部插件，放入 `~/.config/quiteer-loom/plugins/<plugin-id>/` 即可被桌面端自动发现。

## 1. 插件目录结构

```text
~/.config/quiteer-loom/plugins/quiteer-plugin-feishu-bugs/
├── plugin.json        # 插件清单（QuiteerPluginManifest）
└── index.mjs          # 实现 pull / materialize / reportBack 钩子
```

### `plugin.json` 示例

```json
{
  "id": "quiteer-plugin-feishu-bugs",
  "name": "飞书 Bug 表",
  "version": "0.1.0",
  "kind": "bug-tracker",
  "description": "拉取指派给我的待修 Bug，自动下载鉴权截图生成 Agent 任务包",
  "entry": "./index.mjs",
  "credentialsKeys": ["FEISHU_APP_ID", "FEISHU_APP_SECRET"],
  "capabilities": {
    "pull": true,
    "materialize": true,
    "reportBack": true,
    "hasCustomView": false
  }
}
```

## 2. 统一「Agent 友好任务包」落盘规范

当用户在桌面端点击「生成任务包」时，插件只需把清洗后的产物写入项目影子目录：

```text
~/.cache/shadow-toolchain/<project-hash>/tasks/<task-id>/
├── meta.json            # { taskId, sourcePlugin, title, kind, createdAt }
├── task.md              # <400 Tokens 的极简结构化描述（现象、期望、验收标准）
├── design.compact.json  # 可选：清洗掉冗余坐标后的精简 MasterGo/蓝湖 DSL
└── assets/
    └── shot-1.png       # 插件提前用鉴权下载好的本地截图（Agent 直接读图）
```

## 3. Agent 如何零配置消费

落盘后，Codex / 反重力只需运行一行极简命令（或调用 `get_task_packet` MCP 工具）：

```bash
shadow-check task BUG-1042
```

即可在 1–3ms 内拿到精简 `task.md`、本地截图绝对路径和设计 DSL 路径，彻底摆脱第三方 MCP 的 Token 膨胀与图片鉴权障碍。

## 4. 凭据安全隔离

插件密钥统一存放在 `~/.config/quiteer-loom/secrets/<plugin-id>.json`（建议权限 `0600`），仅由插件进程读取，绝不写入宿主仓库，也不暴露给 Agent 上下文。

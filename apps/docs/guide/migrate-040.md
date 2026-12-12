# 从 v0.3.9 迁移到 v0.4.0

先核对[正式发行标签](https://github.com/TaiAiAc/quiteer-loom/releases)。如果最新安装包仍为 v0.3.9，该包应按旧版入口操作。本指南按 v0.4.0 源码编写，执行前请检查实际客户端的工具列表。

## 升级前保留现场

记录桌面版本、`shadow-check --version`、当前项目绝对路径和已有工作区。让正在编辑的会话完成工作，记录有效租约的文件和持有人。保存受管客户端配置与 `~/.config/quiteer-loom/` 的本机备份，按敏感信息保管。重要归档另行备份，避免清缓存。

```sh
shadow-check workspaces list
shadow-check status --project . --json
shadow-check locks --project .
git status --short
```

在原目录升级，避免同时移动仓库或切换缓存根。按[桌面更新](./desktop-updates)安装匹配系统和架构的正式包。独立 CLI 要连同同版 `quiteer-loom-runtime/` 一起更换。退出旧客户端并在没有其他会话使用该项目时停止旧 daemon，再从新版重新连接。

## 新旧入口对照

| v0.3.9 中的操作 | v0.4.0 从哪里开始 |
| --- | --- |
| 在待办页创建任务 | 概览 → 工作区待办 → 添加待办 |
| 资料源里选飞书或蓝湖 | 在「插件」启用飞书表格或蓝湖原型，再进入对应顶栏页签 |
| 接入 AI 工具、查看已发现插件 | 「插件」管理工作区开关，启用 `ai-harness` 后在「AI 接入」管理客户端 |
| 查看前端诊断和端口 | 核对 `frontend-diagnostics`、`port-radar` 开关，分别打开「代码诊断」和「端口雷达」 |
| 查看文件锁和快照 | 在「插件」核对 `git-safety`，从[Git 安全指南](./modules)查找租约和快照命令 |

## Git 安全工具改名

更新 Agent 提示词、工具白名单和自动化脚本中的 MCP 名称。重载客户端后用 `tools/list` 取回实际名称。下表最后两列都接在 `shadow-check` 后面，尖括号表示需要替换的参数。

| 旧 MCP 名称 | 新 MCP 名称 | 插件 CLI | 保留的 CLI 别名 |
| --- | --- | --- | --- |
| `list_file_locks` | `git-safety_list_file_locks` | `plugin git-safety locks` | `locks` |
| `release_file_lock` | `git-safety_release_file_lock` | `plugin git-safety locks unlock <file>` | `locks unlock <file>` |
| `check_branch_overlaps` | `git-safety_check_branch_overlaps` | `plugin git-safety overlaps` | `overlaps` |
| `create_snapshot` | `git-safety_create_snapshot` | `plugin git-safety snapshot <label>` | `snapshot <label>` |

文件保护 Hook 的 `guard` 仍可用，对应 `plugin git-safety guard`。两种写法都要遵守插件开关。不要用解锁或创建快照来探测版本。

## 升级后按顺序读回

1. **工作区**　执行 `shadow-check workspaces list` 和 `shadow-check status --project . --json`。核对 `ok`、`result.projectRoot`、`projectHash`、`runtimePath`，再用 `shadow-check todo --project . --strict` 核对原待办。
2. **插件**　用 `shadow-check plugin list --project . --json` 对照[官方目录](../plugins/)的 12 个 ID 和实际开关。用 `shadow-check plugin status --project . --json` 查看运行状态，遇到缺项先核对当前 daemon 的运行时版本。已有工作区优先考虑[仅追加](./roles)。
3. **租约**　启用 Git 安全后运行 `shadow-check plugin git-safety locks --project .`，比较仍在有效期内的文件与持有人。确认迁移结果前不要手动删除旧锁或强制解锁。
4. **宿主接入**　执行 `shadow-check harness status --project .`，确认受管范围。若开关已保存而同步失败，按[接入管理](./harness-startup)修复，再在目标客户端调用 `get_daemon_status` 并核对项目。
5. **缓存与归档**　从 `result.shadowDir` 确认缓存根，在 `plugin status` 的 `result.plugins` 里核对 `cachePath`。抽查已保存的任务包历史和蓝湖选页。对比 `git status --short`，确认工作树没有多出接入文件。

## 需要回退时

保存脱敏日志和当前配置，退出相关客户端和桌面，待共享会话结束后运行 `shadow-check daemon stop --project .`。从 [v0.3.9 发布页](https://github.com/TaiAiAc/quiteer-loom/releases/tag/v0.3.9)手动安装旧版桌面与对应 CLI、运行时。还原旧版工具名与必要的客户端配置，重新连接原目录，核对在线路径、待办和有效租约。

降级不会自动回滚设置或迁移后的缓存。若旧版看不到数据，先保留两份状态，再对照[文件位置](./architecture)检查路径和备份。不要把过期租约写回正在使用的工作区。

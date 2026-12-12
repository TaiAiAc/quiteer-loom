# 按症状排错

先在目标项目根目录检查连接，再看插件开关、运行健康和客户端同步。需要找到具体命令或错误码时，请查[命令对照](../reference/capabilities)。

## 能看到 Loom 工具，调用却超时

在目标项目的终端分别检查运行时和连接状态。

```sh
shadow-check doctor --project . --json
shadow-check status --project . --json
```

- **找不到运行时。** 检查 `doctor` 的 `daemonRuntime` 和 `mcpRuntime`。完整独立 CLI 包随附 Node、daemon 和 MCP。任一项为 `false` 时，先确认终端调用的是刚安装的 CLI，再从同版归档完整解压，将 `quiteer-loom-runtime/` 保留在可执行文件旁边。重新运行 `doctor`。
- **运行时可用，项目离线。** 两项均为 `true` 而 `status` 返回 `OFFLINE` 时，运行 `shadow-check bootstrap --project . --strict`，再运行上面的 `status`。看到 `ok: true` 后，核对 `result.projectRoot` 指向当前项目。若严格启动失败，保留命令的 stderr。
- **终端在线，Agent 仍超时。** 在客户端核对 MCP 的启动命令和 `--project` 绝对路径，重连后调用 `get_daemon_status`，核对它返回的项目路径。[接入并验证 Agent](./ai-agents)

## 桌面有待办，Agent 却说列表为空

1. **先排除错项目。** 在桌面记下工作区完整目录、记录标题和编号。调用 `get_daemon_status` 核对 `projectRoot`，对照 `shadow-check status --project . --json`。离线时 `list_todos` 仍可能返回旧记录。
2. 在该目录外也能使用 `shadow-check todo --project "<完整目录>" --strict` 读取。若列表一致，接着检查 MCP 配置的项目路径，并让客户端重载后再调用。
3. 记录本机用户、缓存根、是否在另一个 worktree。切新账号、换目录或改缓存根会改变可见数据。相同的 T 编号能出现在不同项目中。

## 找不到插件或提示未启用

执行 `shadow-check plugin list --project . --json`。若缺少目录中的 ID，比较 `shadow-check --version`、桌面版本和 `status` 返回的 `result.runtimePath`，确认连接的 daemon 来自同一套安装资源。若 `enabled` 为 `false` 或看到 `PLUGIN_DISABLED`，在「插件」启用目标后重读清单。

## 已启用但依赖缺失

执行 `shadow-check plugin doctor <id> --project . --json`，将 `<id>` 换为[官方插件 ID](../plugins/)。按 `checks` 中失败的项目补齐 SDK、命令、账号或权限。桌面启动的进程可能使用不同的 PATH。重新启动相关进程并再次体检，最后执行目录中的实际验收命令。

## 启用时出现互斥冲突

如果返回 `PLUGIN_CONFLICT`，先用 `shadow-check plugin list --project . --json` 核对冲突项是否启用。保留原组合，或明确接受停用影响后再[使用 --switch](./plugin-recovery)。提示 `PLUGIN_BUSY` 时先等待当前任务完成。

## 运行降级或熔断

用 `shadow-check plugin status --project . --json` 找到 `degraded` 或 `circuit_open` 的条目，执行 `shadow-check plugin logs <id> --tail 20 --project . --json`。修复依赖、凭据或外部服务后，按[恢复步骤](./plugin-recovery)执行 `shadow-check plugin recover <id> --project . --json`，再复测原操作。

## Harness 同步失败

对照 `shadow-check plugin list --project . --json` 与 `shadow-check harness status --project .`。如果 `toggle.workspaceUpdated` 为 `true` 且 `toggle.harnessSync` 为 `failed`，工作区已更新。先排除同名手写配置冲突，再运行 `shadow-check harness sync --project .`。重载客户端核对 `tools/list` 和 `get_daemon_status`。[管理受管配置](./harness-startup)

## 刚改了类型，为什么没有新错误

确认 `frontend-diagnostics` 已启用，运行 `shadow-check src/app.ts --project . --fresh --strict --json`，替换为实际文件。若见 `not_covered`，核对项目根、tsconfig 的 include/exclude 和项目引用；若见 `checker_unavailable` 或 `checker_exited`，查看项目诊断页的引擎错误，确认项目依赖与编译器可用。超时代表本轮证据不足，保留文件名、标准错误和状态后再重试。[诊断状态和退出码](./state-machines)

## 飞书已登录仍然拉不到表

先确认客户端当前项目的 `shadow-check sources` 有对应别名，再运行 `shadow-check feishu status`。用同一账号直接在飞书中打开表格，检查表格及目标数据表的权限。若原问题是「拿到旧需求」，记录远端一条已知修改，重新拉取后核对该字段和本轮版本。登录认证、文档授权和归档时间都可能单独影响结果。

## 提交可复现的问题

写明安装包文件名、版本、系统与架构、选中的项目目录、实际命令及退出码。附脱敏后的 stderr、期望值和实际值，例如「修改了 A 文件，但 B 文件的这次检查仍返回上一轮 TS2322」。不要附登录凭据或业务表格原文。[GitHub Issues](https://github.com/TaiAiAc/quiteer-loom/issues)

# 插件诊断与恢复

先在项目根目录运行 `shadow-check status --project . --json`，确认 `ok: true`、`result.projectRoot` 和 `result.runtimePath`。部分插件命令会尝试启动 daemon，排查离线问题时应先记录原始状态。

## 从清单到恢复

以 Git 安全为例。换插件时，把 `git-safety` 替换为[目录](../plugins/)里的真实 ID。

```sh
shadow-check plugin list --project . --json
shadow-check plugin status --project . --json
shadow-check plugin logs git-safety --tail 20 --project . --json
```

1. **查开关**　从 `list` 结果中的 `manifest.id` 找到目标，读取 `enabled`。找不到时先查安装包和当前 daemon 的路径。若已停用且确实需要，运行 `shadow-check plugin enable git-safety --project . --json`，再读一次清单。
2. **查健康**　`status` 返回全项目插件状态。按 `result.plugins[].id` 找到条目，核对 `status`、`consecutiveFailures`、`lastError` 和 `cachePath`。`idle` 表示当前空闲，`running` 表示有调用在执行，`degraded` 需要检查失败记录，`disabled` 表示停用。
3. **查原因**　`logs` 读取当前进程保存的近期日志。重启前保留脱敏记录。核对可执行文件路径、账号授权、目录读写权限和网络。等待正在执行的调用完成后再处理 `PLUGIN_BUSY`。
4. **修复后再恢复**　默认连续 3 次计入熔断的失败会使插件进入 `circuit_open`。普通调用会收到 `PLUGIN_CIRCUIT_OPEN`。在修复根因后执行下面的恢复命令，它会重置失败计数并重新体检。体检仍报错时，查看失败项，不要反复重置。

```sh
shadow-check plugin recover git-safety --project . --json
shadow-check plugin status --project . --json
shadow-check plugin git-safety locks --project . --strict
```

核对失败计数、体检结果和原操作是否恢复。未熔断时可直接运行 `shadow-check plugin doctor git-safety --project . --json` 查看检查项。`plugin restart` 对已禁用或已熔断的插件会报错。清缓存可能丢失本地制品，不能替代恢复。

## 预设切换和 --switch 的影响

岗位预设的「仅追加 / 覆盖」决定整组插件的取舍。`--switch` 仅用于单个插件的 `enable` 命令。当目标或已启用插件声明 `conflictsWith` 时，普通启用会返回 `PLUGIN_CONFLICT`。查看冲突详情里的 `target`、`enabled` 和 `reason`，先确认停用影响。

只有接受这些冲突插件被停用时，才使用 `shadow-check plugin enable <id> --switch --project . --json`，把 `<id>` 换成目标 ID。操作会先检查相关插件是否空闲，再停用直接互斥的插件并启用目标。完成后重新读取清单，核对所有受影响的开关和客户端工具。

## 开关已变，客户端没变

| 返回值 | 下一步 |
| --- | --- |
| `toggle.workspaceUpdated: false`、`harnessSync: not_started` | 本次工作区写入未完成。先解决忙碌、互斥或设置错误，重新核对 `enabled`。 |
| `workspaceUpdated: true`、`harnessSync: completed` 或 `not_required` | 工作区已写入。前者已同步，后者本次无需同步。在客户端重载后核对实际工具。 |
| `workspaceUpdated: true`、`harnessSync: failed` | 即使 `ok: false`，开关也已保存。核对 `toggle.enabled` 与 `plugin list`，检查受管配置冲突。 |

用 `shadow-check harness status --project .` 检查接入。确认目标客户端和受管范围，解决冲突后再执行 `shadow-check harness sync --project .`，重载客户端并复查 `tools/list`。[配置归属与冲突保护](./harness-startup)

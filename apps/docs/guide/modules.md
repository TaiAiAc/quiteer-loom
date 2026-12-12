---
description: 用 Quiteer Loom v0.4.0 的 Git 安全插件检查跨会话文件租约、工作树路径重叠和快照覆盖范围。
---

# Git 安全插件

<span id="文件锁、快照与恢复"></span>

改动前查文件租约，多分支并行时查工作树重叠，大改之前再打快照。在「插件 → 研发运维与安全」确认当前工作区已启用「Git 安全」并连接守护进程。终端可以在仓库根目录检查。

```sh
shadow-check plugin doctor git-safety --project . --json
shadow-check locks --project . --strict
shadow-check overlaps --project . --json
```

## 两个 Agent 同时改同一文件

在「概览 → 驾驶舱 → 跨会话文件锁」点「刷新锁表」，查看文件路径、调用方和持有会话。开启相应写入前 Hook 后，`shadow-check guard` 会为目标文件申请租约。不同会话尝试写入同一路径时，有效的租约会让后来的 `guard` 以退出码 `2` 阻止本次操作。

- 默认租约为 **10 分钟**，同一会话再次申请会续期。并行会话需要不同的会话 ID。普通编辑器直接写入、未接入 Hook 或守护进程离线时，都不能依赖租约拦截。
- POSIX 上文件名首尾空白和字面反斜杠有意义。例如 `src/name\part.ts` 和 `src/name/part.ts` 各有自己的租约。核对时以锁表中的完整路径为准。
- 优先让持有者释放或等租约到期。确认原会话已经停写后，可在桌面点「强制解锁」并确认，或执行 `shadow-check locks unlock "src/App.vue" --project .`。

::: warning 核对释放范围
CLI 的 `locks unlock` **省略文件会释放全部锁**。通过 MCP 释放单个会话的一份租约时，向 `git-safety_release_file_lock` 同时传入 `file` 和 `sessionId`。仅传 `sessionId` 会释放该会话持有的所有文件。
:::

## 检查不同工作树的重叠

`shadow-check overlaps` 比较当前仓库的 Git worktree，按仓库相对路径列出至少两棵工作树都改过的文件。打开驾驶舱也能查看「分支间重叠文件」。

扫描覆盖暂存、未暂存、未被忽略的未跟踪文件，以及各分支从默认分支分叉后提交的改动。重命名会同时考虑原路径和新路径。它只比较路径，是否改到了相同行仍需查看差异。

如果 JSON 返回 `result.incomplete: true`，先检查 `result.warnings`。例如找不到默认分支时，已提交改动会漏扫。此时即使重叠列表为空，也应排除警告再合并。

## 确认能恢复什么

在「设置 → Git 安全」填写标签，点「立即打安全快照」，然后在「历史安全快照」核对引用和提交号。终端等价操作如下。

```sh
shadow-check snapshot before-refactor --project .
shadow-check snapshot list --project .
git for-each-ref refs/quiteer-snapshots/
```

| 创建时的工作树 | 快照包含的内容 |
| --- | --- |
| 已跟踪文件有改动 | 保存已跟踪文件的暂存和未暂存改动。若还有未跟踪文件，结果提示这些文件未包含 |
| 只有未跟踪文件 | 创建失败。先把新文件另行备份 |
| 工作树干净且已有提交 | 引用指向当前 `HEAD` |

快照通过 `git stash create` 和 `git update-ref` 写入独立的 `refs/quiteer-snapshots/*`，保留分支历史、工作树和 stash 列表。忽略的文件也不会自动备份。需要取回文件时，先用 `git show "<完整引用>:src/App.vue"` 只读查看当时的内容。Loom 的「运行态 → 操作记录」用于预览和恢复受支持的工作台操作，无法替你回滚 Git 工作树。

## CLI、MCP 与停用影响

下表使用 v0.4.0 的工具名。使用旧安装包时，先以当前客户端的 `tools/list` 返回值为准，详见 [CLI 与 MCP 对照](/reference/capabilities)。

| 操作 | CLI | MCP |
| --- | --- | --- |
| 查询租约 | `shadow-check plugin git-safety locks` | `git-safety_list_file_locks` |
| 释放指定文件 | `shadow-check plugin git-safety locks unlock "src/App.vue"` | `git-safety_release_file_lock` |
| 检查重叠 | `shadow-check plugin git-safety overlaps` | `git-safety_check_branch_overlaps` |
| 创建快照 | `shadow-check plugin git-safety snapshot before-refactor` | `git-safety_create_snapshot` |

上文的短命令与表中的插件命令共用同一工作区。MCP 创建快照还需打开接入配置中的快照能力。

停用 `git-safety` 后，该工作区暂停租约保护、重叠检查和快照操作，相关 MCP 工具也会隐藏。已有 Git 引用保留。停用或清插件缓存都不会主动删除 `plugins/git-safety/locks.json` 内的租约，重新启用后未到期的租约仍有效。

[文件租约与重叠扫描实现](https://github.com/TaiAiAc/quiteer-loom/blob/main/plugins/git-safety/src/file-locks.ts) · [快照实现](https://github.com/TaiAiAc/quiteer-loom/blob/main/plugins/git-safety/src/snapshot.ts)

# 文件锁、快照与恢复

## 两个 Agent 同时改同一文件

在同一项目打开两个会话，写入前的 `guard` 会用「会话 ID + 规范文件路径」登记租约。第二个会话遇到有效租约会收到冲突；默认有效期为十分钟。用 `shadow-check locks` 找持有者，优先让原会话完成或释放。普通编辑器直接写入不会触发 Harness 的 Hook。

当两个 Git worktree 修改了同一路径时，用 `shadow-check overlaps` 查看重叠。它检查 Git 的工作树状态，能识别暂存和未暂存的变化。这回答「哪里已经有重叠改动」；文件锁回答的是「哪个会话正在占用路径」。[文件锁与工作树扫描](https://github.com/TaiAiAc/quiteer-loom/blob/main/modules/toolchain/src/tools/file-locks.ts)

## 确认能恢复什么

- **保存代码现场**时，执行 `shadow-check snapshot before-refactor`，然后用 `git for-each-ref refs/quiteer-snapshots/` 找到引用。`git show <引用>` 可以先检查内容。快照使用 `git stash create`，没有跟踪的新文件不能依靠这个机制备份。
- 要**恢复 Loom 中的一次修改**，打开「工作区 → 操作记录」，选项目与记录，先预览。终端等价入口是 `shadow-check history list --project .` 和 `shadow-check history preview <记录ID> --project .`。若预览提示有后续修改，先查看冲突；预览后数据再变动时需重新预览。
- 要**找回特定需求**，用 `shadow-check task` 找到对应任务包。用 `manage_task_version` 固定需要保留的归档版本。向外部表格回填会更改远端记录，执行前核对目标。

[Git 快照实现](https://github.com/TaiAiAc/quiteer-loom/blob/main/modules/toolchain/src/tools/snapshot.ts) · [操作记录和恢复校验](https://github.com/TaiAiAc/quiteer-loom/blob/main/modules/toolchain/runtime/operation-history.mjs)

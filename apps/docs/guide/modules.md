# 构建、协作与恢复

## 在影子目录构建一次

选择已经能在本机正常开发的 Vite 项目，先安装该项目自己的依赖，保持工作台连接。打开「工具链 → 构建与开发服务」，或在项目根运行以下命令。

```sh
shadow-check bootstrap --strict --project .
shadow-check build --project . --json
shadow-check dev start --project . --json
shadow-check dev logs --project .
shadow-check dev stop --project .
```

构建成功后看返回的 `outDir`，预览时打开 `dev start` 返回的本机 URL。Loom 在每次运行目录中生成配置，继承宿主的插件等设置，覆盖输出和缓存位置。即使宿主配置写有 `build.outDir: 'dist'`，输出目标也指向影子运行目录中的 `build-out`。Electron-Vite 的 main、preload 和 renderer 需要分别合成配置。构建失败时保留日志，缺少预期输出目录也按失败处理。

只改 outDir 管不住会主动写文件的项目插件。Linux 运行器还使用 bubblewrap 的只读宿主挂载并单独放行运行目录，macOS 使用写入限制策略，Windows 使用受限运行器。构建能否成功取决于宿主依赖和操作系统是否允许这种隔离。[配置合成实现](https://github.com/TaiAiAc/quiteer-loom/blob/v0.3.0/modules/toolchain/runtime/compose-config.mjs)

## 两个 Agent 同时改同一文件

在同一项目打开两个会话，写入前的 `guard` 会用「会话 ID + 规范文件路径」登记租约。第二个会话遇到有效租约会收到冲突；默认有效期为十分钟。用 `shadow-check locks` 找持有者，优先让原会话完成或释放。普通编辑器直接写入不会触发 Harness 的 Hook。

当两个 Git worktree 修改了同一路径时，用 `shadow-check overlaps` 查看重叠。它检查 Git 的工作树状态，能识别暂存和未暂存的变化。这回答「哪里已经有重叠改动」；文件锁回答的是「哪个会话正在占用路径」。[文件锁与工作树扫描](https://github.com/TaiAiAc/quiteer-loom/blob/v0.3.0/modules/toolchain/src/tools/file-locks.ts)

## 确认能恢复什么

- **保存代码现场**时，执行 `shadow-check snapshot before-refactor`，然后用 `git for-each-ref refs/quiteer-snapshots/` 找到引用。`git show <引用>` 可以先检查内容。快照使用 `git stash create`，没有跟踪的新文件不能依靠这个机制备份。
- 要**恢复 Loom 中的一次修改**，打开「工作区 → 操作记录」，选项目与记录，先预览。终端等价入口是 `shadow-check history list --project .` 和 `shadow-check history preview <记录ID> --project .`。若预览提示有后续修改，先查看冲突；预览后数据再变动时需重新预览。
- 要**找回特定需求**，从任务包的版本列表选择相应批次。固定版本用于保留资料，向外部表格回填会更改远端记录，执行前核对目标。

[Git 快照实现](https://github.com/TaiAiAc/quiteer-loom/blob/v0.3.0/modules/toolchain/src/tools/snapshot.ts) · [操作记录和恢复校验](https://github.com/TaiAiAc/quiteer-loom/blob/v0.3.0/modules/toolchain/runtime/operation-history.mjs)

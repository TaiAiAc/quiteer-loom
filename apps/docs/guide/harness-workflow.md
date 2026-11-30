# 与 Harness 配合与工作流转

Quiteer Loom 围绕你日常最核心的三条真实链路运转：**编码自动质检**、**外部 Bug/需求拉取与回填**、**人机双向工作区待办**。

## 链路一：编码质检与死循环刹车

1. Harness（如 Codex 执行 `apply_patch`，或 Claude Code 执行 `Edit/Write`）改完文件后，Hook 自动触发 `shadow-check --fresh --agent <name>`。
2. `shadow-check` 从 stdin 解析本次修改的文件列表，通过 Unix Socket 向守护进程查询聚合诊断。
3. **有错误时**：以退出码 `2` 输出极简文本（如 `# src/App.vue (1E)
42:8 [ts2322] ...`），不夹杂冗余 JSON 包装，Agent 直接按行列号修复。
4. **0 错误时**：静默放行（退出码 `0`）；若当前工作区存在未完成待办，则在输出末尾附带 1 行 `[Workspace Todos: N pending — run shadow-check todo or list_todos to review]`，提示 Agent 询问是否接着处理待办。
5. **死循环检测**：`TelemetryTracker` 持续统计同一文件/同类错误连续出现次数；当连续 `>= 3` 次未收敛时，驾驶舱标红预警，并可配合 `refs/quiteer-snapshots/*` 零侵入快照安全回退。

## 链路二：飞书 Bug 表拉取、分块与 Harness 自动回填

对应源码：`modules/toolchain/src/tools/sources-registry.ts`、`task-packet.ts` 与外部插件 `quiteer-plugin-feishu-tables`。

1. **人类预配置一次**：在桌面端「插件与任务包」填好飞书表格 URL 与应用凭证（默认企业自建应用 `App ID / App Secret`，也支持 OAuth），密钥加密隔离在 `~/.config/quiteer-loom/secrets/`。
2. **自然语言触发拉取**：你在 Codex / 反重力里说「帮我拉一下飞书 Bug 表」，Agent 调 `pull_source`（或 `shadow-check pull feishu-bugs`）。
3. **版本隔离与图片去重**：插件拉取记录后，把业务迭代号（`releaseVersion`，如 `v2.4.0`）与拉取批次（`pullRev`，如 `r1/r2/r3`）严格分离；附件截图按 **SHA-256 去重**存入 `assets-pool/`，避免重复拉取膨胀磁盘。
4. **按需分块与自动回填**：你在桌面端勾选若干 Bug 生成任务块交给 Harness；Harness 修完后直接调用 `report_back_source` 把修复状态与备注写回飞书表格（界面刻意不提供人工批量回填按钮，避免打乱 Harness 节奏）。

## 链路三：工作区待办（区别于 AI 记忆）

对应源码：`modules/toolchain/src/tools/todos.ts`、`apps/desktop/src/components/TodoComposerModal.vue`。

- **为什么不是 AI 记忆**：待办是人类因 Harness 调度正忙而暂存的**显式任务实体**，严格按项目工作区隔离在 `todos.json`。
- **人类录入**：点击侧边栏「工作区待办」→「+ 新增待办」弹出独立 **Tiptap** 富文本弹窗，支持排版、P1/P2 等级、草稿自动保存（关窗/ESC 不丢，主栏可「继续草稿」），以及 `Ctrl/Cmd+V` 粘贴截图或拖拽图片（SHA-256 去重落盘 `assets-pool/`）。
- **被动提醒 + 主动查询**：0 报错空闲时由诊断响应被动带出待办计数；当你问「我还有什么没做 / 没忘什么吧」，Agent 调 `list_todos` / `shadow-check todo`，直接拿到纯文本摘要与每张截图的 `[img: <本地绝对路径>]`，多模态模型可直接读图开工。需要完整正文时，调用 `list_todos` 并传入 `{"includeDetails":true}`，可读取原始换行、富文本和附件信息。

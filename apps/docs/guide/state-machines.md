# 核心状态流转全解

本文档严格对照源码状态枚举与转换逻辑，梳理 Quiteer Loom 内 5 组核心状态机。

## 1. 守护进程与双通道引擎状态机

| 状态 | 触发条件 | 行为与降级策略 |
| :--- | :--- | :--- |
| `stopped` | 初始状态或手动停止 | `shadow-check` 默认非严格模式下静默放行（退出码 `0`）；`map`/`skim` 仍可纯本地运行 |
| `starting` | 桌面端点击「一键启动并连接」或 CLI 拉起 | 初始化 `ShadowWorkspace`，迁移 `.oxlintrc.json` 与派生 `tsconfig.json` |
| `ready (ts7)` | 宿主具备 TS 7.1 + `@vue/content-mapper` | `oxlint` 快通道 + TS 7.1 `--watch --runExternalCode` 热通道并行运行 |
| `ready (vue-tsc fallback)` | 缺少 TS 7.1/`@vue/content-mapper` 或出现 `TS18068`/`TS18075` | 自动降级到 `vue-tsc --watch`，对外诊断格式完全一致 |
| `hot-reloading` | 宿主 `eslint`/`tsconfig`/`package.json` 发生修改 | 防抖后重新生成影子配置并重启对应引擎，无需人工重启 |

## 2. 工作区待办生命周期

```text
[未录入] ──(打开 Tiptap 弹窗并输入/ESC/存草稿)──▶ draft (localStorage 草稿箱)
                                                     │ (点击「继续草稿」并提交)
                                                     ▼
  ┌──────────────────────────────────────────▶ pending (待处理 · 触发 0 错误被动提醒)
  │                                                  │ (Agent 认领或人工编辑)
  │ (重开)                                            ▼
  └────────────── done (已完成) ◀──────────── in-progress (进行中)
                       │
                       ▼ (人工或 Harness 调 delete_todo / shadow-check todo rm)
                   [deleted]
```

## 3. 任务包多版本与保留策略状态机

- **拉取入库 (`r1 -> r2 -> r3`)**：同一 `taskId` 多次拉取递增 `pullRev`，保留业务 `releaseVersion` 字段；图片写入全局去重池 `assets-pool/<sha256>.<ext>`。
- **版本锁定 (`pinned`)**：在桌面端或通过 `manage_task_version` 将某批次标为 `Pin`，自动清理时永久跳过。
- **保留清理 (`prune`)**：默认单任务保留最新 `5` 个未锁定批次，超出自动回收旧目录，避免缓存无限增长。

## 4. 死循环预警与 Git 安全快照流转

- `normal` → 连续 3 次以上出现同一文件/同规则错误 → `loop_alert`（驾驶舱红标提示）。
- 任意高风险重构前，Agent 调 `create_snapshot`（或 `shadow-check snapshot`）写入 `refs/quiteer-snapshots/<timestamp>-<label>`，不污染宿主分支与工作区 `git status`。

## 5. 桌面端多窗口弹出与回归状态机

对应源码：`apps/desktop/src-tauri/src/lib.rs`（`open_module_popout` / `dock_back_to_main`）与 `useShadowBridge.ts`。

1. 主窗口停留在某功能详情页（如「托管驾驶舱」）→ 点击右上角「↗ 弹出独立窗口」。
2. 弹出独立 Tauri 子窗口展示该模块，**主窗口自动切回「工作台总览」**，避免双窗重复显示。
3. 在独立窗口点击「↙ 回归主窗口」或直接关闭独立窗 → 通过 `window://dock-back` 事件通知主窗口**无缝切回该模块详情页**。

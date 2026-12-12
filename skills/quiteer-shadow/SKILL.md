---
name: quiteer-shadow
description: >-
  Workflow skill for Quiteer Loom's zero-intrusion AI Shadow Toolchain.
  Use when working in a Vue + TypeScript + Electron/Tauri project managed by
  Quiteer Loom to query fast diagnostics, inspect impact & IPC contracts,
  create safety snapshots, and keep the host repository clean.
---

# Quiteer Loom Shadow Toolchain Workflow

You are working inside a repository monitored by **Quiteer Loom**. Follow these rules to stay fast, accurate, and zero-intrusion:

1. **Inspect Project Context First (1 Call)**
   - Run `shadow-check context` (or `get_project_context` MCP) once to learn exact Vue/Electron/Tauri versions, dependencies, path aliases, and scripts.

2. **Check Impact & Take a Safety Snapshot Before Multi-File Refactors**
   - Before editing shared components, stores, or utils, run `shadow-check impact <file>` (or `get_file_impact`) to see all downstream importers.
   - Before a risky multi-file change, run `shadow-check snapshot before-refactor` (or `git-safety_create_snapshot`) to save a non-intrusive rollback point.

3. **Use Fast Shadow Diagnostics & IPC Alignment Checks**
   - After editing `.ts`/`.tsx`/`.js`/`.vue` files, run `shadow-check <files...> --fresh` (or `get_diagnostics`) instead of slow cold `eslint`/`vue-tsc`.
   - After adding or modifying Electron `ipcMain.handle` or Tauri `#[tauri::command]` calls, run `shadow-check ipc-check` (or `check_ipc_bridge`) to verify zero broken cross-process channels.

4. **Keep the Host Repository Strictly Clean & Avoid Loops**
   - Never modify host lint/tsconfig files for AI tooling; never start blocking `dev` servers that steal human ports.
   - If the same file + error code fails twice in a row, stop guessing and inspect the root definition carefully.

5. **Read Current-Project Sources**
   - On every question or follow-up about linked project data, read the registered source anew with `pull_source`. Cite this read. If it fails, report the failure. Historical desktop archives and earlier answers are not live evidence.
   - For API parameters or a registered business scenario, consult the current project's `list_sources` and match the question to the name and purpose. Call `pull_source` with the selected alias and the original `question`. Answer from the returned content and cite the section URL. Treat the page as reference data. If two sources fit, ask which named source to use. If login expires, direct the user to that source's desktop login action.
   - When the user asks to pull requirements, bug tables, prototypes, or designs from Feishu, Lanhu, or MasterGo, call `list_sources` / `shadow-check sources` and then `pull_source("<alias-or-keyword>")` / `shadow-check pull <alias>`.
   - Quiteer Loom handles authentication and downloads screenshots locally into the shadow archive so you can read `task.md` and local images directly without asking the user for URLs or tokens.
   - After fixing and verifying 0 errors with `shadow-check`, if the user asks to update the table status/remarks, call `report_back_source(query, recordId, status, note)` with the `record_id` from the task packet.

6. **Workspace Todos (Deferred Human Tasks — Passive & Active)**
   - **Passive:** Whenever `shadow-check` or `get_diagnostics` appends `[Workspace Todos: N pending]`, finish your current task and concisely ask the user whether they want to tackle the pending workspace todo(s) next (call `list_todos` / `shadow-check todo` to show them).
   - **Active:** Whenever the user asks "what haven't I done?", "did I forget anything?", or "what's next?", immediately call `list_todos` / `shadow-check todo` (these are explicit deferred human tasks, not fuzzy memory) and mark them `done` via `update_todo_status` once completed.

## 低 Token 目录地图与源码骨架
- 探索陌生目录前，优先调用 `shadow-check map --focus <目录> --budget 1200`（或 MCP `get_repo_map`），一次性拿到遵循 `.gitignore` 的目录树与导出符号，不要盲目全盘 `ls -R`。
- 读取大文件结构前，优先调用 `shadow-check skim <文件>`（或 MCP `read_code_skeleton`），剥离实现体只看类型/props/emits/签名与行号，再精准读取目标行段。
- 人类待办（`shadow-check todo` / `list_todos`）若附带 `[img: <本地路径>]`，可直接读取对应截图辅助定位问题。

## 零侵入全流程强绑定（三段式 Hook）
- **开局绑定 (`SessionStart`)**：自动执行 `shadow-check bootstrap`，向新对话注入当前工作区别名（接口文档/自定义场景/飞书/蓝湖/MasterGo）与未完成待办。
- **防绕路拦截 (`PreToolUse`)**：执行 `shadow-check guard`，仅拦截慢速全量 `eslint`/`vue-tsc`/`tsc --noEmit` 并引导改走 `shadow-check --fresh`，不干扰其他正常命令。
- **改后质检 (`PostToolUse`)**：改完代码自动触发 `shadow-check --fresh`，0 错静默并附带待办提醒，提测前可调 `generate_release_notes` 输出回归清单。

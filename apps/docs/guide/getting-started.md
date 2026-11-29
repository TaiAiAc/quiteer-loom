# 产品定位与零侵入红线

Quiteer Loom 不是另一个接管编码的 AI 编辑器，而是**纯被 Harness（OpenAI Codex、Google Antigravity、Claude Code、Cursor）调用的底层工具链与人类可观测驾驶舱**。

## 分工边界（实事求是）

| 角色 | 入口 | 职责范围 |
| :--- | :--- | :--- |
| **AI Harness（Codex / 反重力等）** | Rust CLI (`shadow-check`) + MCP (`shadow-mcp`) | 获取极简诊断、项目上下文、仓库地图与源码骨架、IPC 桥校验、文件影响面、拉取并回填外部任务、读写工作区待办、创建安全快照 |
| **人类开发者（Quiteer）** | Tauri 2 + Vue 3 桌面工作台（托盘常驻） | 实时观察 Agent 调用轨迹与死循环预警、预配置外部数据源与密钥、浏览/分块任务包、在独立 Tiptap 弹窗录入富文本/贴图待办、清理僵尸进程与端口 |

## 三条硬红线（对应源码实现）

1. **宿主仓库 100% 零侵入**：`ShadowWorkspace`（`modules/toolchain/src/workspace/shadow-workspace.ts`）以宿主路径 SHA-256 前 16 位作为隔离目录 `~/.cache/shadow-toolchain/<project-hash>/`，派生配置、任务包、待办、图片池全写在这里。
2. **绝不绑架 Harness 进程**：不包装或劫持 Codex / Antigravity 终端，所有交互严格通过标准 PostToolUse Hook、CLI 子命令或 MCP stdio 协议完成。
3. **零预置业务厂商与零强制依赖**：仓库内不含飞书/MasterGo/蓝湖硬编码实现，全部通过 `~/.config/quiteer-loom/plugins/` 外挂加载；密钥单独存于 `~/.config/quiteer-loom/secrets/`（`0600` 权限）；不使用 Vitest。

## 本地首次构建与启动

```bash
npm install
npm run build:all
npm run docs:dev   # 启动官方文档站预览
```

> 说明：桌面端 Tauri 打包依赖本机已安装 Rust 工具链与 Node 18+；`shadow-check` 与 `shadow-core` 均为纯 Rust `std` 零外部 crate 依赖实现，编译速度快。

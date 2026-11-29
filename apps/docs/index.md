---
layout: home
hero:
  name: Quiteer Loom
  text: 零侵入 AI 影子工具链与 Agent 可观测工作台
  tagline: 专为 Electron / Tauri + Vue + TypeScript 项目设计：CLI 与 MCP 纯供 Codex / Antigravity 等 Harness 调用，桌面端供人类监控、分块、待办与应急控制。
  actions:
    - theme: brand
      text: 架构与工作原理
      link: /guide/architecture
    - theme: alt
      text: Harness 配合与流转
      link: /guide/harness-workflow
    - theme: alt
      text: 状态机与源码对照
      link: /reference/capabilities
features:
  - title: 100% 宿主仓库零侵入
    details: 所有派生的 oxlint/tsconfig 配置、任务包、待办与去重截图均落在 ~/.cache/shadow-toolchain/<hash>/，绝不污染宿主 Git 仓库。
  - title: 双通道静态诊断 + 纯 Rust 省流
    details: oxlint 增量快通道 + TS 7.1/@vue/content-mapper（自动回退 vue-tsc）热通道；内置纯 Rust shadow-check map/skim 低 Token 读目录与源码骨架。
  - title: 人机双向工作区待办
    details: 区别于 AI 记忆，Tiptap 独立弹窗支持富文本、草稿箱与剪贴板贴图；0 报错时被动提醒 Agent，问“还有什么没做”时主动拉取含图片路径。
  - title: 零预置插件与 10 项自由开关
    details: 飞书表格等外部数据源完全按插件规范外挂；4 端接入内置 10 项默认开启的能力开关（含 Windows-MCP 与 Peekaboo），按需一键裁剪。
---

---
layout: home
hero:
  name: Quiteer Loom
  text: 供 AI Agent 调用的桌面工具箱
  tagline: 你在桌面上整理项目资料和待办。Codex、Claude Code、Cursor 等 Agent 在各自的工作流里调用 Loom，查待办、读项目资料，改完代码就能获取检查结果。
  actions:
    - theme: brand
      text: 让我的 Agent 使用 Loom
      link: /guide/ai-agents
    - theme: alt
      text: Harness 配合与流转
      link: /guide/harness-workflow
    - theme: alt
      text: 下载安装包 (Releases)
      link: https://github.com/TaiAiAc/quiteer-loom/releases
features:
  - title: 100% 宿主仓库零侵入
    details: 派生配置、待办、任务包与 SHA-256 去重截图全部落在 ~/.cache/shadow-toolchain/<hash>/，绝不往业务仓库写配置文件或 Rules。
  - title: 三段式全局 Hook 强绑定
    details: SessionStart 自动注入工作区别名与待办、PreToolUse 毫秒级拦截慢速全量 lint/tsc、PostToolUse 改后自动聚合质检。
  - title: 纯 Rust 省流底座
    details: shadow-check 纯 std 零依赖编译，内置 map（仓库符号地图）与 skim（源码骨架）本地直出，减少 Agent 无效翻文件。
  - title: 多工作区 + 飞书扫码免填密钥
    details: 按本地目录管理多个工作区，单工作区聚合多条飞书/蓝湖/MasterGo 链接及版本号备注；内置飞书模块支持 OAuth 扫码登录自动续期。
  - title: Tiptap 独立弹窗工作区待办
    details: 区别于 AI 模糊记忆的显式人类任务实体，支持富文本、草稿箱与剪贴板贴图；0 错被动提醒，主动查询直出本地截图路径。
  - title: 10 项能力默认开启、自由开关
    details: 内置 6 项核心能力 + Chrome DevTools MCP + Modern Web Guidance + Windows-MCP + Peekaboo，按需一键开关实时同步 4 端配置。
---

<div class="ql-section">
  <div class="ql-bento">
    <div class="ql-card ql-card-dark ql-span-7">
      <div style="font-size:12px;color:#86efac;font-weight:700;letter-spacing:.05em;margin-bottom:8px">PURE RUST AGENT CLI · ~1–3ms IPC</div>
      <div style="font-size:18px;font-weight:700;margin-bottom:10px">极简纯文本输出，专为 Codex / 反重力省上下文</div>
      <pre style="margin:0;background:#1b1f1c;padding:14px;border-radius:10px;font-size:12.5px;line-height:1.6;overflow-x:auto;color:#e5e7eb"><code>$ shadow-check bootstrap
[Quiteer Loom · Workspace Session Bound (0-intrusion)]
# Pre-configured Data Sources:
- feishu-bugs-240 [feishu-table] (v2.4.0) — 2.4.0 结算迭代 Bug 表
- lanhu-prd-240   [lanhu]        (v2.4.0) — 主工作台与设置页原型
[Workspace Todos: 2 pending — run shadow-check todo to review]
$ shadow-check skim src/views/SettingsModal.vue
[Skim: src/views/SettingsModal.vue (216 -> 18 lines, ~91% smaller)]</code></pre>
    </div>
    <div class="ql-card ql-span-5">
      <div style="font-size:12px;color:var(--vp-c-brand-1);font-weight:700;letter-spacing:.05em;margin-bottom:8px">OUT-OF-THE-BOX INSTALLER</div>
      <div style="font-size:18px;font-weight:700;margin-bottom:10px">能内置的全随包内置</div>
      <p style="font-size:13.5px;color:var(--vp-c-text-2);line-height:1.65;margin:0 0 12px">
        通过 GitHub Releases 分发 macOS（ARM64/Intel）、Windows 与 Linux 桌面安装包，随包内置 <code>shadow-check</code>、守护进程、<code>oxlint</code> 与飞书扫码模块，每次启动自动运行 4 项轻量自检。
      </p>
      <pre style="margin:0;background:var(--vp-c-bg-soft);padding:12px;border-radius:10px;font-size:12px;overflow-x:auto;color:var(--vp-c-text-1)"><code># macOS / Linux 一键安装 CLI
curl -fsSL https://raw.githubusercontent.com/TaiAiAc/quiteer-loom/main/scripts/install-cli.sh | bash</code></pre>
    </div>
  </div>
</div>

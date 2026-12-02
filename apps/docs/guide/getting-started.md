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

## 安装命令行 {#install-cli}

在 macOS 或 Linux 安装 `shadow-check`：

```bash
curl -fsSL https://raw.githubusercontent.com/TaiAiAc/quiteer-loom/main/scripts/install-cli.sh | bash
```

## 本地首次构建与启动

```bash
npm install
npm run build:all
npm run docs:dev   # 启动官方文档站预览
```

> 说明：桌面端 Tauri 打包依赖本机已安装 Rust 工具链与 Node 18+；`shadow-check` 与 `shadow-core` 均为纯 Rust `std` 零外部 crate 依赖实现，编译速度快。


## macOS 未签名应用首次打开

从项目的 GitHub Releases 下载与你的芯片架构对应的安装包，并核对版本和发布方提供的校验值。将 Quiteer Loom 拖入“应用程序”，尝试打开一次。如果 macOS 阻止启动，打开“系统设置 → 隐私与安全性”，在该应用对应的提示中选择“仍要打开”，再确认。此授权仅针对该应用。如果系统报告文件损坏或检测到恶意软件，请重新核对下载来源。

桌面主导航为总览、工作区、工具链和接入。原有十个页面可从各组的二级导航进入。连接真实项目后，工具链页面可运行构建、启动开发服务并查看日志。

## 更新桌面工作台

启动工作台时会检查正式版本。在顶栏点「发现新版本」可查看版本说明。点「下载更新」后可以继续工作，也可以点「稍后再说」。下载并校验完成后，先保存正在编辑的内容，再点「重启更新」。也可以从终端打开同一个更新窗口。

```bash
shadow-check ui --module updates
```

首次从 v0.3.0 或更早版本升级，请从 [GitHub Releases](https://github.com/TaiAiAc/quiteer-loom/releases/latest) 安装带更新入口的桌面版本。开发构建若没有内置发布公钥，更新窗口会提供官方发布页入口。

### 维护者配置更新签名

在受信任的机器运行 `npx tauri signer generate -w <私钥保存路径>`，离线备份私钥和口令。把生成的 `.pub` 文件内容保存到 GitHub Actions 仓库变量 `LOOM_UPDATER_PUBLIC_KEY`。将私钥文件的内容保存为仓库 Secret `TAURI_SIGNING_PRIVATE_KEY`，有口令时还需设置 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`。

正式标签应与桌面版本一致。发布工作流将所有支持平台的安装包上传至同一个草稿，签名并生成 `latest.json`。发布草稿前，请确认签名任务成功、清单已上传。升级链依赖已安装客户端内置的公钥，新版本须延续该密钥。

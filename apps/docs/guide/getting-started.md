# 安装并连接第一个项目

在桌面新建一条待办，再从终端读到相同的标题和编号，就完成了第一次连接验收。这个练习在一个空 Git 仓就能做，运行类型检查时再换到已经安装依赖的 Vue 或 TypeScript 项目。

## 选择安装包

先安装桌面版。安装包中带有 `shadow-check` 和它需要的守护进程、Node 运行时及工具资源。新版独立 CLI 归档也随附运行时。手动解压时，请将 `quiteer-loom-runtime/` 与可执行文件放在同一目录。旧归档如果只有一个可执行文件，可安装同版桌面资源。 [官方发行页](https://github.com/TaiAiAc/quiteer-loom/releases/latest)

| 系统 | 在发布页选择 | 第一次打开 |
| --- | --- | --- |
| macOS | Apple 芯片选 `aarch64.dmg`，Intel 芯片选 `x64.dmg` | 将应用拖到「应用程序」，从那里启动 |
| Windows x64 | `x64-setup.exe` 或 `x64_en-US.msi` | 安装完成后从开始菜单打开 Quiteer Loom |
| Linux x64 | Debian/Ubuntu 选 `amd64.deb`，RPM 系选 `.x86_64.rpm`，单文件运行可选 `.AppImage` | 新版 AppImage 以 Ubuntu 24.04（glibc 2.39）为构建基线，需有执行权限 |

### macOS 首次允许打开

若系统因开发者未签名拦住来自官方发行页的应用，先尝试打开一次，再到「系统设置 → 隐私与安全性」，找到本次拦截并点「仍要打开」。如果系统提示文件损坏，重新核对下载来源和芯片架构。

## 准备终端命令 {#install-cli}

先运行 `shadow-check --help`。如果系统找不到命令，可以从同一发行页解压本机的 `shadow-check-*` 压缩包，将可执行文件所在目录加入 PATH。也可以使用仓库提供的安装脚本。

::: code-group
```sh [macOS / Linux]
curl -fsSL https://raw.githubusercontent.com/TaiAiAc/quiteer-loom/main/scripts/install-cli.sh -o /tmp/quiteer-install-cli.sh
sh /tmp/quiteer-install-cli.sh
export PATH="$HOME/.local/bin:$PATH"
shadow-check --help
```

```powershell [Windows PowerShell]
$script = Join-Path $env:TEMP 'quiteer-install-cli.ps1'
Invoke-WebRequest 'https://raw.githubusercontent.com/TaiAiAc/quiteer-loom/main/scripts/install-cli.ps1' -OutFile $script
& $script
# 若安装器提示 PATH 已更新，请新开一个终端
shadow-check --help
```
:::

## 在临时项目里完成一次往返

1. 新建空文件夹 `loom-first-run`，在其中运行 `git init`。记住完整路径。
2. 打开桌面工作台，在顶栏选择该目录并点「连接」。切到「待办」，点「+ 新增待办」，输入标题「验收登录页」，保存后记下界面显示的编号。
3. 在同一目录执行以下命令。在刚创建、没有旧待办的项目中，列表应包含 `T-01` 和「验收登录页」。最后一行检查工作树是否仍然干净。

```sh
shadow-check status --project .
shadow-check todo --project . --strict
git status --short
```

只有终端也可以走通这条路径。换一个全新的临时目录，执行下列命令。已有项目请使用实际返回的编号。

```sh
git init
shadow-check bootstrap --project . --strict
shadow-check todo add "验收登录页" --project . --strict
shadow-check todo --project . --strict
shadow-check todo done T-01 --project . --strict
shadow-check daemon stop --project .
```

`bootstrap` 会确认当前项目的 IPC 端点能应答；空项目里的类型引擎可能暂时不可用，仍然可以保存和读取待办。想让 Agent 接手刚才的任务，继续做一次 MCP 读回。[接入并验证 Agent](./ai-agents)

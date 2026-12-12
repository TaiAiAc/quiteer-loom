# 更新桌面工作台

在「设置」核对「工作台版本」，点击「检查更新」。发现新版本时，先读版本说明。点击「下载更新」后可以继续工作，也可以选择「稍后再说」。下载并校验完成后，保存编辑内容，再点「重启更新」。使用 CLI 也可以打开更新窗口。

```sh
shadow-check ui --module updates
```

## 签名失败或无法更新

保留当前可用版本，记录安装包名称、系统与错误信息，核对网络与来源后选择「重新下载」。如果签名仍不通过，请停止安装该包，保留报错并[反馈问题](https://github.com/TaiAiAc/quiteer-loom/issues)。不要绕过签名检查。没有内置发布公钥的开发构建可能只提供正式发布页入口。

## 手动安装与版本核对

从 [GitHub Releases](https://github.com/TaiAiAc/quiteer-loom/releases) 选择匹配系统和架构的正式包，按[首次安装](./getting-started)操作。重启后在「设置」核对工作台版本。若另装过命令行，还要执行 `shadow-check --version`，重新连接后用 `shadow-check status --project . --json` 核对项目和 `result.runtimePath`。独立 CLI 的 PATH 可能仍指向旧版。

[查看 v0.4.0 升级与回退步骤](./migrate-040)

### 维护者配置更新签名

在受信任的机器运行 `npx tauri signer generate -w <私钥保存路径>`，离线备份私钥和口令。把生成的 `.pub` 文件内容保存到 GitHub Actions 仓库变量 `LOOM_UPDATER_PUBLIC_KEY`。将私钥文件的内容保存为仓库 Secret `TAURI_SIGNING_PRIVATE_KEY`，有口令时还需设置 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`。

正式标签应与桌面版本一致。发布工作流将所有支持平台的安装包上传至同一个草稿，签名并生成 `latest.json`。发布草稿前，请确认签名任务成功、清单已上传。升级链依赖已安装客户端内置的公钥，新版本须延续该密钥。

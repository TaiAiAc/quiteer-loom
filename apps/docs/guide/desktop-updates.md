# 更新桌面工作台

启动工作台时会检查正式版本。在顶栏点「发现新版本」可查看版本说明。点「下载更新」后可以继续工作，也可以点「稍后再说」。下载并校验完成后，先保存正在编辑的内容，再点「重启更新」。也可以从终端打开同一个更新窗口。

```bash
shadow-check ui --module updates
```

首次从 v0.3.0 或更早版本升级，请从 [GitHub Releases](https://github.com/TaiAiAc/quiteer-loom/releases/latest) 安装带更新入口的桌面版本。开发构建若没有内置发布公钥，更新窗口会提供官方发布页入口。

### 维护者配置更新签名

在受信任的机器运行 `npx tauri signer generate -w <私钥保存路径>`，离线备份私钥和口令。把生成的 `.pub` 文件内容保存到 GitHub Actions 仓库变量 `LOOM_UPDATER_PUBLIC_KEY`。将私钥文件的内容保存为仓库 Secret `TAURI_SIGNING_PRIVATE_KEY`，有口令时还需设置 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`。

正式标签应与桌面版本一致。发布工作流将所有支持平台的安装包上传至同一个草稿，签名并生成 `latest.json`。发布草稿前，请确认签名任务成功、清单已上传。升级链依赖已安装客户端内置的公钥，新版本须延续该密钥。

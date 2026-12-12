---
description: 用 CDP 附着正在运行的 Chromium 或 Electron 页面，核对目标并采集截图、页面结构和错误现场。
---

# Web / Electron 验证

## 场景

复现白屏后，先确认连接到发生问题的页面，再采集截图、页面结构、控制台与网络错误。`web-electron-verify` 复用已有窗口，适合保留登录态和复现现场。

## 依赖

- 在受控的 Chromium 或 Electron 调试实例上开启 CDP，默认地址为 `http://127.0.0.1:9222`。使用独立测试环境，只向本机开放调试端口。
- 在「插件 → 研发诊断与工具 → Web / Electron 验证」打开「配置」，按实际端口设置 `cdpEndpoint`。`devCommand` 仅作手动启动提示。
- 打开「环境体检」，确认 `playwright-cli` 或 `chrome-devtools-mcp` 至少有一个可用。默认优先使用 Playwright CLI。体检会访问调试端点的 `/json/version`。

## 一步验证

启用插件后，在项目根目录验证附着。只有一个目标页面时可直接运行。

```sh
shadow-check plugin web-electron-verify attach-check --json
```

核对返回的 `backend` 与 `page`。若有多个页面，加 `--url` 指定唯一匹配的完整地址。需要保存现场时，把下面的示例地址换成当前页面的实际地址。

```sh
shadow-check plugin web-electron-verify capture-bundle --url "http://localhost:5173/" --json
```

按 `bundlePath` 打开清单，按 `screenshotPath` 检查截图。Playwright 保存 HTML，Chrome DevTools MCP 保存可访问性快照。日志与网络记录受附着时机和后端缓冲限制。外置缓存中的原始制品可能包含业务数据，分享前先审阅。

## 常见报错

- **CDP 不可用**　核对调试端口与应用的 HTTP 服务端口。体检只认提供浏览器版本和调试 WebSocket 地址的 CDP 端点。
- **附着或采集失败**　排除重复标签页并核对完整 URL。Electron 截图超时时，将应用窗口恢复到正常渲染状态。关闭「复用已运行的实例」后，需手动启动新实例，再传 `--fresh-instance`。

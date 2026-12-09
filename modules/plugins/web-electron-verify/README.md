# Web / Electron 验证

在用户控制的 Electron 渲染进程或 Chromium 页面上附着 CDP。插件市场的抽屉提供配置、环境检查和缓存管理。采集命令接受已打开的目标页面，保留应用和页面状态。

## 使用

从 Loom 源码目录调用下列命令。发行包内使用 `resources/plugins/web-electron-verify/src/cli.mjs` 对应的实际路径。

```sh
node modules/plugins/web-electron-verify/src/cli.mjs doctor --project /path/to/app --json
node modules/plugins/web-electron-verify/src/cli.mjs attach-check --project /path/to/app --json
node modules/plugins/web-electron-verify/src/cli.mjs capture-bundle --project /path/to/app --url http://localhost:5173/ --json
node modules/plugins/web-electron-verify/src/cli.mjs console-errors --project /path/to/app --json
node modules/plugins/web-electron-verify/src/cli.mjs cache clear --project /path/to/app --json
```

先用应用自己的方式启用 Chromium 远程调试，在目标进程的启动参数中提供 `--remote-debugging-port=9222`。Chromium 可以使用独立的用户数据目录。存在多个页面时，传入完整的 `--url`，且只允许一个页面匹配。使用 `--cdp-endpoint` 可覆盖本次连接地址。

| 抽屉设置 | 默认值 | 行为 |
| --- | --- | --- |
| `cdpEndpoint` | `http://127.0.0.1:9222` | Chromium CDP HTTP 地址。 |
| `preferCliOverMcp` | `true` | 按偏好选择已安装的后端。 |
| `reuseRunningInstance` | `true` | 设为 `false` 时，由调用者启动新实例，再传 `--fresh-instance` 确认。 |
| `devCommand` | 空 | 作为用户手动启动的提示，例如 `pnpm dev:with-im`。 |

`doctor` 探测 `playwright-cli`、可选的 `chrome-devtools-mcp` 和 CDP 的 `/json/version`，返回可复制的安装命令。Chrome DevTools 使用标准 MCP stdio 连接，通过同一个 CDP 地址附着。存在首选后端时由它执行采集，采集失败时原样报告后端错误码。

## 产物与覆盖范围

产物默认写入 `~/.cache/shadow-toolchain/<project-hash>/plugins/web-electron-verify/`，并遵循 Loom 的 `SHADOW_TOOLCHAIN_CACHE_DIR` 和 `XDG_CACHE_HOME`。命令返回紧凑摘要以及清单和截图的绝对路径。清单包含采集入口、采集后端、观察范围和各产物 SHA-256。相同内容复用同一份清单。摘要仅保留页面来源，原始制品可能包含应用页面或日志中的敏感数据。

Playwright 产物含 PNG、HTML DOM、控制台及网络错误。Chrome DevTools MCP 以可访问性快照保存页面结构。日志与网络错误的观察窗口从附着开始，可获取的历史取决于后端缓冲，完整请求正文不在采集范围。Electron 截图需要正在渲染的窗口，隐藏窗口可能超时。对 HTTP 错误状态和采集窗口内可观察的失败请求分别记录。收集失败时以非零状态和结构化错误码退出。`console-errors` 发现错误时以 `CONSOLE_ERRORS` 退出，同时保留记录供复查。

```sh
npm run build:ts
npx --no-install tsx --test modules/plugins/web-electron-verify/test/verify.test.ts
```

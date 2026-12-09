# Context7 依赖文档

插件市场默认关闭 Context7。用 `shadow-daemon plugin enable context7 --project <项目目录> --json` 启用，用 `shadow-daemon plugin doctor context7 --project <项目目录> --json` 查看环境体检和可复制的安装命令。体检只检查本机启动条件。首次通过 `npx` 查询文档时才下载上游 MCP 包。

`CONTEXT7_API_KEY` 可选。网桥优先读取 Quiteer Loom 保存的项目插件配置，否则沿用同名环境变量。插件市场在配置响应中显示掩码，体检只显示是否设置。

从 Quiteer Loom 源码仓库运行以下命令。网桥需要先完成 `npm run build:ts` 并为目标项目启用 Context7。

```sh
node modules/plugins/context7/src/cli.mjs scan --project <项目目录>
node modules/plugins/context7/src/cli.mjs mcp --project <项目目录>
node modules/plugins/context7/src/cli.mjs bridge --project <项目目录>
```

- `scan` 输出 JSON。`mcp` 通过 stdio 提供同一份 `context7_scan_dependencies` 工具结果。项目目录在服务启动时确定。
- `bridge` 作为第二个 stdio MCP 入口，启动 PATH 上已安装的 `context7-mcp`，没有时使用 `npx`。使用上游的 `resolve-library-id` 和 `query-docs` 工具查询所需库。
- 扫描覆盖项目根和向下三层，跳过隐藏目录、依赖目录、生成目录和目录符号链接。输出中的版本是依赖清单声明的范围。路径、Git URL 等来源显示为 `null`。结果按稳定顺序输出，供客户端选择库和版本。
- 本地扫描不访问网络。网桥的工作目录、npm 缓存与临时文件位于 `~/.cache/shadow-toolchain/<project-hash>/plugins/context7/`（沿用 Loom 的缓存目录覆盖项）。

```sh
npx --no-install tsx --test modules/plugins/context7/test/context7.test.ts
```

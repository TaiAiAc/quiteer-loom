---
description: 在本地核对依赖范围，按需通过 Context7 MCP 查询匹配的库文档。
---

# Context7 依赖文档

## 场景

升级 Vue 前，先确认哪个子项目声明了哪个版本范围，再让 Agent 查对应 API。`context7` 把本地扫描和联网查文档拆成两步，你可以只做第一步。

## 依赖

在「插件 → AI 接入与知识 → Context7 依赖文档」启用插件，打开「插件详情」查看体检。网桥需要 Node.js 20.18.1 或更高版本，优先使用 `PATH` 中的 `context7-mcp`，否则首次查询时由 `npx` 下载 `@upstash/context7-mcp`。可在详情中保存可选的 `CONTEXT7_API_KEY`。

## 一步验证

在目标项目根目录运行本地扫描。

```sh
shadow-check plugin context7 scan --json
```

在结果中查找 `manifests` 和 `libraries`。扫描覆盖根目录及向下三层的 `package.json`、`Cargo.toml` 和 `pubspec.yaml`。`version` 表示清单声明的范围，路径和 Git 来源可能显示 `null`。要确认精确安装版本，再核对锁文件。

[同步受管客户端](/guide/harness-startup)后，可用 `context7_scan_dependencies` 扫描，再用 `context7_resolve_library_id` 确认库 ID，最后用 `context7_query_docs` 查询文档。后两步会把查询内容交给上游服务，请只提供必要的库名、版本和问题。

## 常见报错

- **扫描为空**　核对工作区根目录与清单层级。扫描会跳过隐藏目录、依赖目录和目录符号链接。
- **体检通过但无法查文档**　体检只检查本机启动条件。检查守护进程能否找到 `context7-mcp` 或 `npx`，再核对下载权限、服务连通性与密钥。缺少可选的 `ctx7` 只会产生警告。

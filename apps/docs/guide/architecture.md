# 一次请求经过哪些进程

当你在终端输入 `shadow-check todo`，以及让 Agent 调用 `list_todos` 时，两者都需要定位同一个项目。路径选错，两个接口都可能正常工作，却读出两份不同的清单。

![桌面工作台、Rust CLI 和 MCP stdio 服务按项目路由，通过本地 IPC 访问守护进程；守护进程连接诊断引擎和影子目录。](../media/request-path.svg)

## 从目录到项目身份

Loom 把项目根目录转成绝对路径，解析已有的符号链接，再对规范路径做 SHA-256，取前 16 个十六进制字符作为项目标识。因此，同一目录经过符号链接一般能命中同一份状态；两个同名的 `apps/web` 只要绝对路径不同，就有各自的待办、锁和运行目录。移动项目会改变这条映射。桌面的工作区登记和项目的磁盘身份是两件事。

## 两段不同的通信

- **Agent → MCP** 使用 stdio。客户端启动配置中登记的 MCP 进程，先协商协议，再枚举或调用工具。列出工具只能证明 MCP 已经启动。
- **CLI 或 MCP → daemon** 使用按项目定位的本机 IPC。Unix 使用影子目录内的 `daemon.sock`，Windows 使用含项目标识的命名管道。消息按行传输 JSON，包含请求 ID 和方法名；响应返回结果或错误。Rust 的 `bootstrap` 检查健康响应中的项目标识，再决定是否需要启动后台进程。
- **daemon → 引擎、插件**。守护进程维护诊断和监视器，按操作读写工作区数据。飞书插件还需要远端授权。健康探测成功只验证了本地这一跳。

## 哪些文件放在哪里

| 数据 | 默认位置或标识 | 检查方式 |
| --- | --- | --- |
| 项目缓存根 | `~/.cache/shadow-toolchain/<项目标识>/` | 设置了 `SHADOW_TOOLCHAIN_CACHE_DIR` 时使用指定根，随后才考虑 `XDG_CACHE_HOME` |
| 检查配置和运行文件 | 影子根内的 `config/`、`runtime/`、`build/` | `config/tsconfig.shadow.json` 和影子 Lint 配置在此生成 |
| 用户配置和插件 | `~/.config/quiteer-loom/` 及各 Agent 的用户配置目录 | 区分当前项目的登记数据、用户级别的凭据和客户端接入配置 |
| Git 安全快照 | 当前 Git 仓的 `refs/quiteer-snapshots/*` | 用 `git for-each-ref refs/quiteer-snapshots/` 可见，不会出现在当前分支提交序列中 |

工作区会拒绝位于宿主项目内的影子缓存。项目源文件仍可由你或 Agent 正常编辑。快照会在 Git 对象库登记引用；主动对业务文件执行当前版本的格式化同样会写文件。核验工具是否新增配置或缓存时，比较连接前后的 `git status --short`。

[项目目录实现](https://github.com/TaiAiAc/quiteer-loom/blob/v0.3.0/modules/toolchain/src/workspace/shadow-workspace.ts) · [Rust 端点发现](https://github.com/TaiAiAc/quiteer-loom/blob/v0.3.0/crates/shadow-check/src/admin_ops.rs) · [IPC 协议](https://github.com/TaiAiAc/quiteer-loom/blob/v0.3.0/packages/protocol/src/protocol.ts)

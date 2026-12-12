---
description: 在 Windows、macOS 和 Linux 查询本机 TCP 监听端口，确认占用进程和操作风险。
---

# 端口雷达

## 场景

开发服务报 `EADDRINUSE` 时，先查监听地址、端口和 PID，再决定复用服务、改端口或停止进程。`port-radar` 查看本机 TCP 监听情况，扫描本身无需联网。

## 依赖

在「插件 → 研发运维与安全 → 端口雷达」启用插件。Windows 需要 `netstat`，macOS 和 Linux 需要 `lsof`。系统权限决定可见的进程范围。

## 一步验证

在目标工作区执行只读扫描。

```sh
shadow-check ports list
```

选择一个已知服务，对照顶栏「端口雷达 → 全部 → 刷新扫描」中的地址、端口和 PID。CLI 加 `--json` 后，`raw` 字段保留系统命令的原始文本。Windows 下还要核对连接状态为 `LISTENING`。

::: warning 结束进程会中断服务
验证时只需查看列表。确需停止时，先确认 PID、进程名和归属，优先使用服务自身的停止方式。桌面「结束进程」会要求二次确认。CLI 的 `shadow-check ports kill <pid>` 直接执行，Windows 会强制结束进程树，macOS 和 Linux 发送 `SIGTERM`。
:::

## 常见报错

- **未找到本机端口扫描工具**　运行 `shadow-check plugin doctor port-radar --json`，检查系统命令是否在守护进程的 `PATH` 中。
- **找不到已知端口**　将「仅开发进程」改为「全部」，清空搜索条件，确认服务仍在本机监听 TCP。UDP 端口不在扫描范围。

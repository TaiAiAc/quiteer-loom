# 读懂诊断状态

工作台连接成功后，仍需确认这次保存已被类型检查覆盖。

## 一次保存怎样产生可信的诊断

在已有依赖和 tsconfig 的项目中替换下面的相对路径。加上 `--strict` 能让自动化区分「无错误」和「本轮没查完」。

```sh
shadow-check src/app.ts --fresh --strict --project . --json
```

![新鲜诊断分流至 Lint 与类型检查；覆盖保存后返回本轮结果，未覆盖或引擎失败时返回不完整。](../media/fresh-cycle.svg)

Lint 可以针对传入文件重新运行，类型检查来自持续运行的 watch 周期。Loom 会等一个开始时间覆盖保存时点、且已经结束的周期。若只改动被导入的依赖，旧周期可能还保留修改前的类型结论，此时提前读取会产生误判。

| 结果 | 在输出中看什么 | 在严格模式中如何处理 |
| --- | --- | --- |
| 查完且无错误 | `typecheckFreshness.status` 为 `complete`；相应文件无需 TS 检查时可为 `not_applicable` | 默认退出 0。仍可单独阅读警告 |
| 查完且有错误 | 错误计数、文件及位置，常见类型错误如 `TS2322` | 默认退出 2。修复后重复同一条命令 |
| 当前轮没有覆盖或引擎不可用 | `not_covered`、`timeout`、`checker_exited`、`checker_unavailable`、`unverified`，或 `lintFailure` | 退出 1。先处理范围、依赖或引擎错误 |
| daemon 离线 | stderr 的连接提示 | 退出 1。先重新连接项目 |

普通 Hook 可以在工具不可用时放行，一次成功退出不能独立证明文件已检查。需要据此决定合并或交付时，使用严格模式并保存标准错误。[诊断返回协议](https://github.com/TaiAiAc/quiteer-loom/blob/main/packages/protocol/src/protocol.ts) · [覆盖周期的判断](https://github.com/TaiAiAc/quiteer-loom/blob/main/modules/toolchain/src/engines/fresh-cycle-gate.ts)

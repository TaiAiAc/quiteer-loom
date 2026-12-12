# 读懂诊断状态

先确认当前项目启用「前端项目诊断」（`frontend-diagnostics`），再看引擎是否就绪、这次保存是否被覆盖。连接成功只说明项目的 daemon 可以应答。

## 从工作区开关查到本轮结果

```sh
shadow-check status --project . --json
shadow-check plugin list --project . --json
shadow-check plugin status --project . --json
shadow-check --project . --fresh --strict --json
```

- **连接和开关**　核对 `result.projectRoot`，再从插件清单读 `enabled`。若已停用，在「插件」启用后重新查看「代码诊断」。空闲状态 `idle` 只能说明插件当前没有在执行调用。
- **引擎**　从 `status` 的 `result.engines` 分别看 `lint` 和 `typecheck`。启动中或错误状态应先看 `detail`。类型检查使用 `fallback` 时仍需要当前轮经过验证的结果。
- **全项目验收**　最后一条命令不传文件路径。改动本地 Oxlint 配置或其多层 `extends` 引用后，等待全量重扫完成。遥测中的 `acceptanceReady` 要求类型检查完整且已验证，引擎为 `ready` 或 `fallback`，Lint 已禁用或就绪且没有失败，并且错误数为零。需要 Lint 的项目还要单独确认它实际启用。

## 一次保存怎样产生可信的诊断

在已有依赖和 tsconfig 的项目中替换下面的相对路径。加上 `--strict` 能让自动化区分「无错误」和「本轮没查完」。

```sh
shadow-check src/app.ts --fresh --strict --project . --json
```

![新鲜诊断分流至 Lint 与类型检查；覆盖保存后返回本轮结果，未覆盖或引擎失败时返回不完整。](../media/fresh-cycle.svg)

Lint 可以针对传入文件重新运行，类型检查来自持续运行的 watch 周期。Loom 会等一个开始时间覆盖保存时点、且已经结束的周期。若只改动被导入的依赖，旧周期可能还保留修改前的类型结论，此时提前读取会产生误判。

| 结果 | 在输出中看什么 | 在严格模式中如何处理 |
| --- | --- | --- |
| 完成且零错误 | `typecheckFreshness.status` 为 `complete`；相应文件无需 TS 检查时可为 `not_applicable` | 默认退出 0。仍可单独阅读警告 |
| 查完且有错误 | 错误计数、文件及位置，常见类型错误如 `TS2322` | 默认退出 2。修复后重复同一条命令 |
| 未覆盖或引擎不可用 | `not_covered`、`timeout`、`checker_exited`、`checker_unavailable`、`unverified`，或 `lintFailure` | 退出 1。先处理范围、依赖或引擎错误 |
| daemon 离线 | stderr 的连接提示 | 退出 1。先重新连接项目 |

普通 Hook 可以在工具不可用时放行，一次成功退出不能独立证明文件已检查。需要据此决定合并或交付时，使用严格模式并保存标准错误。[诊断返回协议](https://github.com/TaiAiAc/quiteer-loom/blob/main/packages/protocol/src/protocol.ts) · [覆盖周期的判断](https://github.com/TaiAiAc/quiteer-loom/blob/main/modules/plugins/frontend-diagnostics/src/fresh-cycle-gate.ts)

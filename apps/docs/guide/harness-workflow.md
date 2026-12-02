# 从飞书链接到可读的任务包

假设验收清单存放在飞书多维表格中，你希望 Agent 按其中一条记录修改代码。先让 Loom 确认「这条链接属于哪个项目」，再确定「Agent 正在读哪一次拉取的结果」。一条登记记录、一次远端拉取和一个已归档版本可以有不同的生命周期。

![项目登记别名后，插件凭已授权账号读取远端，成功时形成版本和附件；本地可以继续读已归档的某一版。](../media/source-flow.svg)

## 登记来源并验证账号

1. 在顶栏确认项目路径。打开「接入 → 插件与任务包」；在来源区域点「+ 添加链接」，填入飞书链接和可辨识的别名，例如「登录验收」。
2. 在飞书区域查看登录状态，按提示安装飞书 CLI 或完成登录。登录后先读一条你自己能在飞书里看到的记录。登录成功后，目标表格仍须向该账号或应用授权。
3. 在终端列出来源并拉取别名。留意返回的任务 ID、拉取批次或错误。只有在第一步登记的项目下操作，别名才对应预期来源。

```sh
shadow-check feishu status
shadow-check sources --project .
shadow-check pull "登录验收" --project . --strict
shadow-check task --project . --strict
```

`task` 不带 ID 时列出项目中的任务包；再运行 `shadow-check task <任务ID> --project .` 查看指定包。任务包索引记录当前版本、版本列表和资产信息。多维表格的记录 ID 可用于后续回填，电子表格的行定位方式取决于插件及其返回值。

## 把「读取」和「拉取」说清楚

v0.3.0 的 `list_sources` 用来发现别名，`pull_source` 执行插件拉取，`get_task_packet` 可读取已经归档的内容。需要最新远端数据时，可以明确要求：「找到当前项目的登录验收来源，先调用 pull_source，再读本次生成的任务包。如果拉取失败，告诉我失败原因。」仅凭 `get_task_packet` 成功无法证明远端刚刚更新过。

在桌面可比较历史版本、固定需要保留的版本并清理旧版本。删除、清理和向飞书回填属于会改变数据的操作；先核对项目、记录 ID、字段、目标状态和账号。在验证只读接入时，列来源、拉取和阅读已足够。

[飞书插件和授权方式](https://github.com/TaiAiAc/quiteer-loom/tree/v0.3.0/modules/plugins/feishu-tables/src) · [任务包索引实现](https://github.com/TaiAiAc/quiteer-loom/blob/v0.3.0/modules/toolchain/src/tools/task-packet.ts) · [接口文档和实时读取的评审范围](../reference/preview)

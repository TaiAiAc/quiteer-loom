# 工作台交互约定

四个主入口保持原有十个子页。顶栏目录决定连接目标；查看登记详情与切换当前项目使用不同的按钮。托盘、命令行与再次启动都定位到同一个主窗口。官网文档使用普通链接，支持复制地址、在新标签页打开及直接访问。

## Canonical UI Map

| Capability | Canonical owner | Source of truth | Allowed variants | Verification |
|---|---|---|---|---|
| Select/Listbox | 原生 select | 工作区资料及版本筛选 | 选项面板由操作系统绘制 | 键盘选择和深色模式 |
| Form | TodoComposerModal、目录表单 | useShadowBridge 与守护进程返回值 | 编辑已有待办与新建草稿 | scripts/test-desktop-todos.mjs |
| Scrollbar | 桌面 style.css、文档浏览器 | 各页内容区 | 日志和弹窗独立滚动 | 窄屏与键盘滚动 |
| Toast | App.vue 的 showToast | 操作回执 | 表单内保留可恢复的错误 | 桌面回归 |
| CRUD | App.vue、ModalLayer | 当前项目路径与记录版本 | 所有移除操作经 requestConfirm | scripts/test-desktop-todos.mjs |

提交待办须等守护进程确认。离线、冲突、配额或磁盘错误保留编辑输入，确认窗内焦点不能落到背景。诊断是否完整以引擎状态为准。每次切换项目均丢弃旧项目的迟到数据。宿主路径和待办筛选仅在本地工作台使用。

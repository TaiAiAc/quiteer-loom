---
version: alpha
name: Quiteer Loom
description: 本地项目工作台与中文使用手册
colors:
  primary: "#214c38"
  canvas: "#f3f5f3"
  ink: "#192b23"
typography:
  sans:
    fontFamily: "Inter, Segoe UI, PingFang SC, Microsoft YaHei, Noto Sans CJK SC, sans-serif"
  mono:
    fontFamily: "IBM Plex Mono, ui-monospace, Consolas, monospace"
rounded:
  card: "10px"
spacing:
  overview-gap: "18px"
components:
  button: {}
  card: {}
  dialog: {}
---

# Quiteer Loom 界面设计

桌面端面向管理本地项目的开发者。顶部始终呈现当前目录，侧栏分为总览、工作区、工具链和接入。总览使用实际连接状态、项目路径和工具目录，遥测数值随守护进程的真实回包显示。

官网首先解释项目源码与影子缓存分别存在哪里。路径树是静态目录示意，链接直接落到安装、接入或命令参考。窄屏按阅读顺序将示意图放在介绍之后。

两端共用 `apps/shared/loom-theme.css`。桌面在 `apps/desktop/src/style.css` 映射现有控件变量，官网在 VitePress 的 `custom.css` 映射文档变量。墨色标题、灰白分层和淡绿选区区分内容层级。深色模式独立设置内容、边界、文字和操作颜色。正文使用本机无衬线字体，路径和命令使用等宽字体。状态既有颜色也有文字。

import { defineConfig } from 'vitepress';

export default defineConfig({
  base: process.env.VITEPRESS_BASE || '/',
  title: 'Quiteer Loom',
  description: '零侵入 AI 影子工具链与 Agent 可观测工作台（纯被 Harness 调用）',
  lang: 'zh-CN',
  lastUpdated: true,
  themeConfig: {
    logo: '/logo.svg',
    outline: { label: '本页目录', level: 2 },
    docFooter: { prev: '上一篇', next: '下一篇' },
    lastUpdated: { text: '最近更新' },
    darkModeSwitchLabel: '外观',
    lightModeSwitchTitle: '切换浅色模式',
    darkModeSwitchTitle: '切换夜间模式',
    sidebarMenuLabel: '文档目录',
    returnToTopLabel: '回到顶部',
    skipToContentLabel: '跳到正文',
    nav: [
      { text: '工作原理', link: '/guide/architecture' },
      { text: 'Harness 配合', link: '/guide/harness-workflow' },
      { text: '状态流转', link: '/guide/state-machines' },
      { text: '能力手册', link: '/reference/capabilities' },
      { text: '下载安装包', link: 'https://github.com/TaiAiAc/quiteer-loom/releases' },
    ],
    sidebar: [
      {
        text: '核心原理',
        items: [
          { text: '产品定位与零侵入红线', link: '/guide/getting-started' },
          { text: '架构与工作原理', link: '/guide/architecture' },
          { text: '与 Harness 配合与工作流转', link: '/guide/harness-workflow' },
          { text: '核心状态流转全解', link: '/guide/state-machines' },
        ],
      },
      {
        text: '使用与扩展',
        items: [
          { text: '桌面端模块与待办弹窗', link: '/guide/modules' },
          { text: 'AI 工具接入、开关与外部插件', link: '/guide/ai-agents' },
          { text: 'CLI / MCP 全量参考（对照源码）', link: '/reference/capabilities' },
        ],
      },
    ],
    socialLinks: [{ icon: 'github', link: 'https://github.com/TaiAiAc/quiteer-loom' }],
    footer: {
      message: 'MIT Licensed · 100% 宿主仓库零侵入',
      copyright: 'Copyright © 2026 TaiAiAc / Quiteer',
    },
  },
});

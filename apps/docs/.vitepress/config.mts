import { defineConfig } from 'vitepress';

export default defineConfig({
  lang: 'zh-CN',
  title: 'Quiteer Nose',
  description: '面向 Electron / Tauri + Vue + TypeScript 项目的零侵入 AI 影子工具链工作台与毫秒级 Rust CLI',
  base: process.env.VITEPRESS_BASE ?? '/quiteer-nose/',
  head: [
    ['link', { rel: 'icon', type: 'image/svg+xml', href: '/logo.svg' }],
  ],
  themeConfig: {
    logo: '/logo.svg',
    siteTitle: 'Quiteer Nose',
    nav: [
      { text: '快速开始', link: '/guide/getting-started' },
      { text: '内置模块', link: '/guide/modules' },
      { text: 'AI 工具接入', link: '/guide/ai-agents' },
      { text: '架构设计', link: '/guide/architecture' },
      { text: 'GitHub Releases', link: 'https://github.com/Quiteer/quiteer-nose/releases' },
    ],
    sidebar: [
      {
        text: '使用指南',
        items: [
          { text: '30 秒快速上手', link: '/guide/getting-started' },
          { text: '内置聚合模块一览', link: '/guide/modules' },
          { text: '四端 AI 工具接入', link: '/guide/ai-agents' },
          { text: '混合架构与通信协议', link: '/guide/architecture' },
        ],
      },
    ],
    socialLinks: [
      { icon: 'github', link: 'https://github.com/Quiteer/quiteer-nose' },
    ],
    footer: {
      message: 'Zero-Intrusion AI Shadow Toolchain Workbench · Built by Quiteer',
      copyright: 'MIT Licensed · Copyright © 2026 Quiteer',
    },
    outline: {
      label: '本页目录',
    },
    docFooter: {
      prev: '上一页',
      next: '下一页',
    },
  },
});

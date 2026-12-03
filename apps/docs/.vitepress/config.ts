import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitepress';

const repo = 'https://github.com/TaiAiAc/quiteer-loom';

// Each feature PR ships its detailed instructions alongside its implementation.
const featureGuides = [
  ['接口与场景文档', 'source-setup'],
  ['每次查询登记链接', 'live-reads'],
  ['DeepSeek Harness', 'deepseek'],
  ['启动时自动接入', 'harness-startup'],
  ['更新设置与发布签名', 'desktop-updates'],
].filter(([, slug]) => existsSync(fileURLToPath(new URL(`../guide/${slug}.md`, import.meta.url))))
  .map(([text, slug]) => ({ text, link: '/guide/' + slug }));

export default defineConfig({
  lang: 'zh-CN',
  markdown: { codeCopyButtonTitle: '复制代码' },
  title: 'Quiteer Loom',
  description: '从连接第一个项目到读懂每一次诊断。Quiteer Loom 桌面工作台、CLI 与 MCP 中文手册。',
  base: process.env.VITEPRESS_BASE || '/',
  themeConfig: {
    logo: '/logo.svg',
    siteTitle: 'Quiteer Loom',
    nav: [
      { text: '上手', link: '/guide/getting-started' },
      { text: '工作原理', link: '/guide/architecture' },
      { text: '命令速查', link: '/reference/capabilities' },
      { text: '下载安装包', link: repo + '/releases/latest' },
    ],
    sidebar: [
      { text: '开始使用', items: [
        { text: '安装与第一次连接', link: '/guide/getting-started' },
        { text: '让 Agent 读到待办', link: '/guide/ai-agents' },
        { text: '从飞书链接到任务包', link: '/guide/harness-workflow' },
      ] },
      { text: '理解运行结果', items: [
        { text: '请求路径与文件位置', link: '/guide/architecture' },
        { text: '诊断状态', link: '/guide/state-machines' },
        { text: '文件锁、快照与恢复', link: '/guide/modules' },
      ] },
      { text: '查询与排错', items: [
        { text: 'CLI 与 MCP 对照', link: '/reference/capabilities' },
        { text: '按症状排错', link: '/guide/troubleshooting' },
        { text: '版本与升级', link: '/reference/preview' },
      ] },
    ].concat(featureGuides.length ? [{ text: '集成操作指南', items: featureGuides }] : []),
    search: {
      provider: 'local',
      options: {
        translations: {
          button: { buttonText: '搜索文档', buttonAriaLabel: '搜索文档' },
          modal: {
            displayDetails: '显示详细内容', resetButtonTitle: '清空搜索', backButtonTitle: '返回',
            noResultsText: '未找到相关内容',
            footer: {
              selectText: '打开', selectKeyAriaLabel: '回车键', navigateText: '选择',
              navigateUpKeyAriaLabel: '向上键', navigateDownKeyAriaLabel: '向下键',
              closeText: '关闭', closeKeyAriaLabel: '退出键',
            },
          },
        },
      },
    },
    outline: { level: [2, 3], label: '本页内容' },
    docFooter: { prev: '上一篇', next: '下一篇' },
    returnToTopLabel: '返回顶部',
    sidebarMenuLabel: '文档目录',
    socialLinks: [{ icon: 'github', link: repo }],
  },
});

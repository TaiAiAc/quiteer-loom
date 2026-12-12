import { defineConfig } from 'vitepress';

const repo = 'https://github.com/TaiAiAc/quiteer-loom';
const base = process.env.VITEPRESS_BASE || '/';

export default defineConfig({
  lang: 'zh-CN',
  markdown: { codeCopyButtonTitle: '复制代码' },
  title: 'Quiteer Loom',
  description: '按项目启用插件，让团队与 Agent 共享任务、诊断和排障证据。v0.4.0 桌面工作台、CLI 与 MCP 使用指南。',
  base,
  head: [['link', { rel: 'icon', type: 'image/svg+xml', href: base + 'logo.svg' }]],
  ignoreDeadLinks: false,
  sitemap: {
    hostname: 'https://taiaiac.github.io/quiteer-loom/',
    transformItems: items => items.filter(({ url }) => url !== 'guide/live-reads.html'),
  },
  themeConfig: {
    logo: '/logo.svg',
    siteTitle: 'Quiteer Loom',
    nav: [
      { text: '快速上手', link: '/guide/getting-started' },
      { text: '按岗位使用', link: '/guide/roles' },
      { text: '插件目录', link: '/plugins/' },
      { text: '命令与排错', link: '/reference/capabilities' },
      { text: '下载', link: repo + '/releases/latest' },
    ],
    sidebar: [
      { text: '开始使用', items: [
        { text: '快速上手', link: '/guide/getting-started' },
        { text: '按岗位使用', link: '/guide/roles' },
        { text: '接入并验证 Agent', link: '/guide/ai-agents' },
        { text: '迁移到 v0.4.0', link: '/guide/migrate-040' },
      ] },
      { text: '插件目录', link: '/plugins/', items: [
        { text: '协作与资料源', items: [
          { text: '飞书表格', link: '/guide/harness-workflow' },
          { text: '蓝湖原型', link: '/plugins/lanhu' },
        ] },
        { text: 'AI 接入与知识', items: [
          { text: 'AI 接入管理', link: '/guide/harness-startup' },
          { text: 'Context7', link: '/plugins/context7' },
          { text: 'Graphify', link: '/plugins/graphify' },
        ] },
        { text: '研发诊断与工具', items: [
          { text: '前端项目诊断', link: '/guide/state-machines' },
          { text: 'Flutter / Dart', link: '/plugins/flutter-dart' },
          { text: 'DBHub', link: '/plugins/dbhub' },
          { text: 'Web / Electron 验证', link: '/plugins/web-electron-verify' },
        ] },
        { text: '研发运维与安全', items: [
          { text: 'Sentry', link: '/plugins/sentry' },
          { text: '端口雷达', link: '/plugins/port-radar' },
          { text: 'Git 安全', link: '/guide/modules' },
        ] },
      ] },
      { text: '工作原理', items: [
        { text: '请求路径与文件位置', link: '/guide/architecture' },
        { text: '接口与自定义来源', link: '/guide/source-setup' },
        { text: 'DeepSeek 项目配置', link: '/guide/deepseek' },
      ] },
      { text: '命令与排错', items: [
        { text: 'CLI 与 MCP 对照', link: '/reference/capabilities' },
        { text: '按症状排错', link: '/guide/troubleshooting' },
        { text: '插件诊断与恢复', link: '/guide/plugin-recovery' },
        { text: '桌面更新', link: '/guide/desktop-updates' },
        { text: '版本记录', link: '/reference/preview' },
      ] },
    ],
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

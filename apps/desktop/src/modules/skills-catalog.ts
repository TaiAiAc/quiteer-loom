export interface CuratedSkillEntry {
  id: string;
  name: string;
  author: string;
  trustBadge: '内置原生' | '官方认证' | '核心作者';
  tokenFootprint: '极低' | '低' | '中';
  description: string;
  repoUrl: string;
  /** npx skills add 的源仓库标识；builtin 表示直接写入内置 SKILL.md */
  source: string;
  skillFlag?: string;
  installCommand: string;
}

/**
 * Quiteer Loom 精选官方白名单 Skills 目录
 * 只收录官方团队与核心生态作者维护的高密度 Skill，避免上下文膨胀与供应链风险。
 */
export const CURATED_SKILLS: CuratedSkillEntry[] = [
  {
    id: 'quiteer-shadow',
    name: 'Quiteer Shadow 工作流',
    author: 'Quiteer Loom',
    trustBadge: '内置原生',
    tokenFootprint: '极低',
    description:
      '教 Codex 与反重力开局用 shadow-check context 查栈、改后走毫秒级影子诊断、严守宿主只读与防死循环纪律。',
    repoUrl: 'https://github.com/TaiAiAc/quiteer-loom',
    source: 'builtin:quiteer-shadow',
    installCommand: '内置直写用户全局 ~/.codex & ~/.gemini & ~/.claude skills',
  },
  {
    id: 'node-experimental-check',
    name: 'Node.js · 新 API 可用性检查',
    author: 'James Snell',
    trustBadge: '核心作者',
    tokenFootprint: '低',
    description: '在 Claude Code 中核对部署环境的 Node.js 版本，用随技能提供的探测脚本确认新 API 和启动参数可用。',
    repoUrl: 'https://github.com/jasnell/node-skills',
    source: 'jasnell/node-skills',
    skillFlag: 'node-experimental-check',
    installCommand: 'npx --yes skills add jasnell/node-skills --skill node-experimental-check --agent claude-code -g -y',
  },
  {
    id: 'node-test-runner',
    name: 'Node.js · 原生测试运行器',
    author: 'James Snell',
    trustBadge: '核心作者',
    tokenFootprint: '低',
    description: '在 Claude Code 中按项目的 Node.js 版本使用 node:test 的测试过滤、失败重跑和模拟断言等能力。',
    repoUrl: 'https://github.com/jasnell/node-skills',
    source: 'jasnell/node-skills',
    skillFlag: 'node-test-runner',
    installCommand: 'npx --yes skills add jasnell/node-skills --skill node-test-runner --agent claude-code -g -y',
  },
  {
    id: 'vue-best-practices',
    name: 'Vue 3 Best Practices',
    author: 'vuejs-ai',
    trustBadge: '官方认证',
    tokenFootprint: '低',
    description:
      'Vue 3 + Composition API + <script setup> + TypeScript 最佳实践，防止 AI 退回过时写法。',
    repoUrl: 'https://github.com/vuejs-ai/skills',
    source: 'vuejs-ai/skills',
    installCommand: 'npx skills add vuejs-ai/skills -g -y',
  },
  {
    id: 'antfu-vue',
    name: 'Anthony Fu · Vue / Vite',
    author: 'antfu',
    trustBadge: '核心作者',
    tokenFootprint: '低',
    description:
      'Vue / Vite 核心成员维护的现代 Vue 3.5 与工具链工程实践，代码风格克制干净。',
    repoUrl: 'https://github.com/antfu/skills',
    source: 'antfu/skills',
    skillFlag: 'vue',
    installCommand: 'npx skills add antfu/skills --skill vue -g -y',
  },
  {
    id: 'modern-web-guidance',
    name: 'Modern Web Guidance',
    author: 'Google Chrome',
    trustBadge: '官方认证',
    tokenFootprint: '低',
    description:
      'Chrome 团队维护的现代 Web 平台基线规范（CSS 布局、Web API、无障碍与性能），经 Token 精简评估。',
    repoUrl: 'https://github.com/googlechrome/modern-web-guidance',
    source: 'GoogleChrome/modern-web-guidance',
    installCommand: 'npx skills add GoogleChrome/modern-web-guidance -g -y',
  },
  {
    id: 'chrome-devtools',
    name: 'Chrome DevTools Skill',
    author: 'Google Chrome',
    trustBadge: '官方认证',
    tokenFootprint: '极低',
    description:
      '配合 Chrome DevTools MCP 使用，指导 Agent 高效排查页面 Console 报错、DOM 与网络请求。',
    repoUrl: 'https://github.com/ChromeDevTools/chrome-devtools-mcp',
    source: 'ChromeDevTools/chrome-devtools-mcp',
    skillFlag: 'chrome-devtools',
    installCommand: 'npx skills add ChromeDevTools/chrome-devtools-mcp --skill chrome-devtools -g -y',
  },
  {
    id: 'playwright-cli',
    name: 'Playwright CLI E2E',
    author: 'Microsoft',
    trustBadge: '官方认证',
    tokenFootprint: '低',
    description:
      '微软官方 Playwright CLI Skill，让 Codex / 反重力改完前端界面后自动跑回归验证。',
    repoUrl: 'https://github.com/microsoft/playwright-cli',
    source: 'microsoft/playwright-cli',
    skillFlag: 'playwright-cli',
    installCommand: 'npx skills add microsoft/playwright-cli --skill playwright-cli -g -y',
  },
  {
    id: 'web-design-guidelines',
    name: 'Vercel Web Design Guidelines',
    author: 'Vercel',
    trustBadge: '官方认证',
    tokenFootprint: '低',
    description:
      '按 Vercel Web Interface Guidelines 检查前端代码的可访问性和交互设计。',
    repoUrl: 'https://github.com/vercel-labs/agent-skills',
    source: 'vercel-labs/agent-skills',
    skillFlag: 'web-design-guidelines',
    installCommand: 'npx skills add vercel-labs/agent-skills --skill web-design-guidelines -g -y',
  },
];

import type { LoomPluginCategory } from '@shadow/protocol';

export const categories = {
  collaboration: '协作与资料源', 'ai-knowledge': 'AI 接入与知识',
  'dev-diagnostics': '研发诊断与工具', 'dev-ops': '研发运维与安全',
} as const satisfies Record<LoomPluginCategory, string>;

interface CatalogMeta {
  keywords?: string;
  surface: 'tab' | 'overview-widget' | 'detail-only';
  label: string;
  page?: string;
  primaryAction?: string;
}
export const pluginCatalogMeta: Readonly<Record<string, CatalogMeta>> = {
  'quiteer-plugin-feishu-tables': { surface: 'tab', label: '飞书表格', page: 'sources-feishu', primaryAction: '打开飞书表格' },
  'lanhu-design': { surface: 'tab', label: '蓝湖原型', page: 'sources-lanhu', primaryAction: '查看蓝湖原型' },
  'ai-harness': { surface: 'tab', label: 'AI 接入', page: 'setup', primaryAction: '管理 AI 接入' },
  context7: { surface: 'detail-only', label: 'Context7' },
  'sentry-observability': { surface: 'detail-only', label: 'Sentry Observability', keywords: 'Sentry 异常 可观测性 排障 现场包 发版回归' },
  graphify: { surface: 'detail-only', label: 'Graphify' },
  'frontend-diagnostics': { surface: 'tab', label: '代码诊断', page: 'toolchain', primaryAction: '打开诊断' },
  'flutter-dart': { surface: 'detail-only', label: 'Flutter / Dart' },
  dbhub: { surface: 'detail-only', label: 'DBHub' },
  'web-electron-verify': { surface: 'detail-only', label: 'Web / Electron 验证' },
  'port-radar': { surface: 'tab', label: '端口雷达', page: 'port-radar', primaryAction: '查看监听端口' },
  'git-safety': { surface: 'overview-widget', label: 'Git 安全', page: 'git-safety', primaryAction: '查看安全快照' },
};
export const mountLabels = { tab: '顶栏入口', 'overview-widget': '概览模块', 'detail-only': '插件详情' };
export function metaFor(id: string): CatalogMeta | undefined {
  return pluginCatalogMeta[id];
}
export const ROLE_PRESETS = [
  { id: 'general-product', label: '通用办公 / 产品', plugins: ['quiteer-plugin-feishu-tables', 'lanhu-design'] },
  { id: 'qa-verify', label: '测试验收', plugins: ['quiteer-plugin-feishu-tables', 'lanhu-design', 'web-electron-verify', 'port-radar'] },
  { id: 'frontend', label: '前端开发', plugins: ['frontend-diagnostics', 'port-radar', 'git-safety', 'ai-harness', 'context7', 'lanhu-design', 'sentry-observability'] },
  { id: 'backend-fullstack', label: '后端 / 全栈', plugins: ['frontend-diagnostics', 'dbhub', 'port-radar', 'git-safety', 'ai-harness', 'context7', 'graphify', 'sentry-observability'] },
  { id: 'client-cross', label: '跨端客户端', plugins: ['flutter-dart', 'web-electron-verify', 'port-radar', 'git-safety', 'ai-harness'] },
];
export type RolePreset = typeof ROLE_PRESETS[number];
export function registeredPresetIds(preset: RolePreset, catalog: readonly { id: string }[]): string[] {
  const registered = new Set(catalog.map(plugin => plugin.id));
  return preset.plugins.filter(id => registered.has(id));
}

export const baseTabs = [
  { id: 'overview', label: '概览' }, { id: 'plugins-hub', label: '插件' },
  { id: 'runtime', label: '运行态' }, { id: 'settings', label: '设置' },
];

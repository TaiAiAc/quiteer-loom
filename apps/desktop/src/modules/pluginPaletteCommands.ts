import type { PaletteCommand } from '../components/CommandPalette.vue';
import type { PluginEntry } from '../services/pluginMarketplaceApi';
import { metaFor } from './pluginCatalogMeta';

type CommandPlugin = Pick<PluginEntry, 'id' | 'name' | 'icon' | 'status' | 'enabled'>;

export function pluginPaletteCommands(plugins: readonly CommandPlugin[]): PaletteCommand[] {
  const navigation: PaletteCommand[] = [];
  const mutations: PaletteCommand[] = [];
  for (const plugin of plugins) {
    const meta = metaFor(plugin.id);
    const isolated = plugin.status === 'circuit_open';
    const keywords = [plugin.id, plugin.name, meta?.label, meta?.keywords].filter(Boolean).join(' ');
    navigation.push({
      id: plugin.enabled && !isolated && meta?.page ? 'page:' + meta.page : 'detail:' + plugin.id,
      group: plugin.enabled ? '插件' : '未启用插件（回车前往开启）',
      label: (meta?.primaryAction ?? plugin.name) + (isolated ? ' · 已隔离' : ''),
      icon: plugin.icon, keywords,
    });
    if (plugin.enabled && !isolated) {
      mutations.push({
        id: 'disable:' + plugin.id, group: '插件', label: '禁用 ' + (meta?.label ?? plugin.name),
        icon: plugin.icon, keywords: '禁用 ' + plugin.id + ' 禁用 ' + plugin.name,
      });
    }
  }
  return [...navigation, ...mutations];
}

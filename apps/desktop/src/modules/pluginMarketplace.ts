import type { ConfigField, PluginEntry, RuntimeStatus, UiSurface } from '../services/pluginMarketplaceApi';

export const pluginSurfaces = {
  toggle: { level: 'L1', actions: 'inline' },
  drawer: { level: 'L2', actions: 'details' },
  'workspace-page': { level: 'L3', actions: 'workspace' },
} as const satisfies Record<UiSurface, { level: string; actions: string }>;

export const runtimeStates = {
  disabled: { label: '已停用', color: 'secondary' },
  running: { label: '运行中', color: 'success' },
  idle: { label: '空闲', color: 'secondary' },
  degraded: { label: '降级', color: 'warning' },
  'circuit_open': { label: '已熔断', color: 'destructive' },
} as const satisfies Record<RuntimeStatus, { label: string; color: string }>;

export function pluginIssue(plugin: Pick<PluginEntry, 'status' | 'doctorStatus' | 'doctor' | 'lastError' | 'conflictNotice'>) {
  if (plugin.status === 'circuit_open') return { kind: 'isolated', label: '已隔离', color: 'destructive' } as const;
  if (plugin.conflictNotice?.trim()) return { kind: 'conflict', label: '插件冲突', color: 'warning' } as const;
  if (plugin.lastError?.code === 'PLUGIN_DOCTOR_FAILED' || plugin.doctorStatus === 'fail' || plugin.doctor.some(check => check.status === 'missing')) {
    return { kind: 'doctor', label: '依赖待配置', color: 'warning' } as const;
  }
}

export function workspacePageTabs(plugins: readonly PluginEntry[]) {
  return plugins.flatMap(plugin => plugin.enabled && plugin.uiSurface === 'workspace-page' && plugin.workspacePage
    ? [plugin.workspacePage]
    : []);
}

export function installChecks(plugin: PluginEntry) {
  return plugin.doctor.filter(check => check.status === 'missing' && check.installCommand);
}

export function inputType(field: ConfigField, revealed: boolean): 'number' | 'password' | 'text' {
  if (field.type === 'number') return 'number';
  return field.type === 'string' && field.secret && !revealed ? 'password' : 'text';
}

export function runtimeAction(plugin: PluginEntry) {
  if (!plugin.enabled) return null;
  return plugin.status === 'circuit_open'
    ? { action: 'recover', label: '解除熔断' } as const
    : { action: 'restart', label: '重启' } as const;
}

export function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 MB';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const power = Math.min(units.length - 1, Math.max(0, Math.floor(Math.log(bytes) / Math.log(1024))));
  return `${(bytes / 1024 ** power).toFixed(power ? 1 : 0)} ${units[power]}`;
}

import { conflictNotice } from '../modules/pluginMarketplace';
import { invoke, isTauri } from '@tauri-apps/api/core';
import {
  isPluginConfigValue, LOOM_PLUGIN_RUNTIME_MODES, parseLoomPluginManifest, parsePluginDoctorChecks, PLUGIN_SECRET_MASK,
  type LoomPluginCategory, type PluginConfigResult, type PluginCommandName, type PluginCommandResult, type PluginCommands,
  type PluginDoctorResult, type PluginListItem, type PluginRuntimeState, type PluginStatusResult,
} from '@shadow/protocol';
import { createMarketplaceMock } from './pluginMarketplaceMock';

export type PluginCategory = LoomPluginCategory;
export type UiSurface = 'toggle' | 'drawer' | 'workspace-page';
export type RuntimeMode = 'in-process' | 'external-cli' | 'mcp-bridge' | 'daemon-sidecar';
export type RuntimeStatus = PluginRuntimeState['status'];
export type WorkspacePage = 'sources-feishu' | 'sources-lanhu';

export interface DoctorCheck {
  id: string;
  label: string;
  status: 'pass' | 'warning' | 'missing';
  version?: string;
  message?: string;
  installCommand?: string;
}

export type PluginConfig = Record<string, string | number | boolean>;
export type ConfigField = { key: string; label: string; description?: string; required?: boolean } & (
  | { type: 'string'; secret?: boolean }
  | { type: 'number'; min?: number; max?: number }
  | { type: 'boolean' }
  | { type: 'select'; options: { value: string; label: string }[] }
);

export interface MarketplacePlugin {
  id: string;
  name: string;
  description: string;
  version: string;
  category: PluginCategory;
  icon: string;
  enabled: boolean;
  recommended: boolean;
  recommendation?: string;
  mode: RuntimeMode;
  status: RuntimeStatus;
  navSlot?: { title: string; route: string };
  conflictsWith?: readonly string[];
  /** Presentation text when a protocol adapter supplies a confirmed conflict. */
  conflictNotice?: string;
  lastError?: PluginRuntimeState['lastError'];
  statusDetail?: string;
  latestMs: number | null;
  p50Ms: number | null;
  cacheBytes: number;
  doctor: DoctorCheck[];
  doctorStatus?: PluginDoctorResult['status'];
}

export type PluginEntry = MarketplacePlugin & (
  | { uiSurface: 'toggle' }
  | { uiSurface: 'drawer' }
  | { uiSurface: 'workspace-page'; workspacePage: WorkspacePage | null }
);

export interface PluginDetails {
  configSchema: ConfigField[];
  config: PluginConfig;
  cachePath: string;
  aiTools?: { name: string; status: 'synced' | 'pending' | 'unavailable' }[];
  capabilities: string[];
}

export interface PluginCall {
  id: string;
  timestamp: string;
  caller: string;
  pluginName: string;
  tool: string;
  durationMs: number;
  status: 'success' | 'failure' | 'blocked';
  summary?: string;
}

export interface PluginLog {
  id: string;
  timestamp: string;
  level: 'info' | 'warning' | 'error';
  message: string;
  code?: string;
}

export interface MarketplaceSnapshot {
  plugins: PluginEntry[];
  calls: PluginCall[];
  stack: string[];
  isolationProtected?: boolean;
  kpis?: PluginStatusResult['kpis'];
}

type PluginMutation =
  | { action: 'set-enabled'; pluginId: string; enabled: boolean; switchConflicts?: boolean }
  | { action: 'doctor'; pluginId?: string }
  | { action: 'save-config'; pluginId: string; config: PluginConfig }
  | { action: 'clear-cache' | 'sync-ai-tools' | 'restart' | 'recover'; pluginId: string };

export type MarketplaceOperation =
  | { action: 'snapshot' }
  | { action: 'details' | 'logs'; pluginId: string }
  | PluginMutation;

export type MarketplaceRequest = { version: 1; projectRoot: string } & MarketplaceOperation;
// Each success includes the updated snapshot. Details, config saves and AI sync
// also return details, while the logs operation returns a bounded log array.
export type MarketplaceReply =
  | { ok: true; version: 1; snapshot: MarketplaceSnapshot; details?: PluginDetails; logs?: PluginLog[] }
  | { ok: false; code: string; message: string; incomplete: true };
export type MarketplaceMockTransport = (request: MarketplaceRequest) => Promise<MarketplaceReply>;
export type MarketplaceResult = Extract<MarketplaceReply, { ok: true }> & { source: 'ipc' | 'mock'; warning?: string };

// Schema inspection is a daemon command and has no Tauri handler.
type DesktopPluginCommand = Exclude<PluginCommandName, 'plugin_schema' | 'plugin_mcp' | 'plugin_cli'>;
type CommandArgs<K extends DesktopPluginCommand> = { projectRoot: string } & PluginCommands[K]['args'];
export type PluginTransport = <K extends DesktopPluginCommand>(command: K, args: CommandArgs<K>) => Promise<unknown>;

const tauriCommands = {
  plugin_sentry: (args) => invoke('plugin_sentry', args),
  plugin_list: (args) => invoke('plugin_list', args),
  plugin_status: (args) => invoke('plugin_status', args),
  plugin_doctor: (args) => invoke('plugin_doctor', args),
  plugin_enable: (args) => invoke('plugin_enable', args),
  plugin_disable: (args) => invoke('plugin_disable', args),
  plugin_config_get: (args) => invoke('plugin_config_get', args),
  plugin_config_set: (args) => invoke('plugin_config_set', args),
  plugin_cache_clear: (args) => invoke('plugin_cache_clear', args),
  plugin_logs: (args) => invoke('plugin_logs', args),
  plugin_restart: (args) => invoke('plugin_restart', args),
  plugin_recover: (args) => invoke('plugin_recover', args),
} satisfies { [K in DesktopPluginCommand]: (args: CommandArgs<K>) => Promise<unknown> };

const tauriTransport: PluginTransport = (command, args) => {
  const handlers: { [K in DesktopPluginCommand]: (args: CommandArgs<K>) => Promise<unknown> } = tauriCommands;
  return handlers[command](args);
};

function tauriRuntime(): boolean {
  return isTauri() || (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window);
}

function browserPreview(): boolean {
  return typeof window !== 'undefined' && (import.meta.env?.DEV
    || (['http:', 'https:'].includes(window.location.protocol)
      && ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname)));
}

function invalid(command: string): never {
  throw new Error(`${command} 的 IPC 响应与插件协议 v1 不匹配。`);
}

function readList(items: readonly PluginListItem[]) {
  if (!Array.isArray(items)) invalid('plugin_list');
  return items.map((item: PluginListItem) => {
    if (!item || typeof item.enabled !== 'boolean' || typeof item.recommended !== 'boolean'
      || !Array.isArray(item.matchedStacks) || !item.matchedStacks.every(stack => typeof stack === 'string')
      || (item.doctor !== null && (!item.doctor || !['pass', 'warn', 'fail'].includes(item.doctor.status)))) {
      invalid('plugin_list');
    }
    const manifest = parseLoomPluginManifest(item.manifest);
    if (item.category !== undefined && item.category !== manifest.category) invalid('plugin_list');
    return { ...item, category: manifest.category, manifest };
  });
}

const routePages: Readonly<Partial<Record<string, WorkspacePage>>> = {
  'quiteer-plugin-feishu-tables': 'sources-feishu', 'lanhu-design': 'sources-lanhu',
};
const categoryIcons: Record<LoomPluginCategory, string> = {
  collaboration: 'lucide:table-2',
  'ai-knowledge': 'lucide:network',
  'dev-diagnostics': 'lucide:activity',
  'dev-ops': 'lucide:terminal',
};

function readRuntime(state: PluginRuntimeState, command: string): PluginRuntimeState {
  if (!state || typeof state.id !== 'string' || !LOOM_PLUGIN_RUNTIME_MODES.includes(state.runtimeMode)
    || !['idle', 'running', 'degraded', 'circuit_open', 'disabled'].includes(state.status)
    || typeof state.cachePath !== 'string' || !Number.isFinite(state.cacheBytes)
    || (state.lastLatencyMs !== null && !Number.isFinite(state.lastLatencyMs))
    || (state.p50LatencyMs !== null && !Number.isFinite(state.p50LatencyMs))) invalid(command);
  return state;
}

function checksOf(doctor: PluginDoctorResult): DoctorCheck[] {
  return parsePluginDoctorChecks(doctor.checks).map(check => ({
    id: check.key, label: check.label, status: check.status === 'warn' ? 'warning' : check.status === 'fail' ? 'missing' : 'pass',
    version: check.version, message: check.detail, installCommand: check.installCmd,
  }));
}

export function createPluginMarketplaceApi(transport?: PluginTransport | null, previewMock?: MarketplaceMockTransport) {
  const native = tauriRuntime();
  const send = transport ?? (native ? tauriTransport : undefined);
  const mock = !send && (transport === null || browserPreview()) ? previewMock ?? createMarketplaceMock() : undefined;
  let doctorProject: string | undefined;
  let recentChecks = new Map<string, DoctorCheck[]>();

  async function command<K extends DesktopPluginCommand>(
    projectRoot: string, name: K, args: PluginCommands[K]['args'],
  ): Promise<PluginCommandResult<K>> {
    if (!send) throw new Error('当前环境不支持插件 IPC。');
    const reply = await send(name, { projectRoot, ...args }) as PluginCommandResult<K>;
    if (reply?.ok === true && Object.hasOwn(reply, 'result')) return reply;
    if (reply?.ok === false && reply.incomplete === true && typeof reply.code === 'string'
      && typeof reply.message === 'string') return reply;
    return invalid(name);
  }

  async function call<K extends DesktopPluginCommand>(projectRoot: string, name: K, args: PluginCommands[K]['args']) {
    const reply = await command(projectRoot, name, args);
    return unwrap<K>(reply);
  }

  function unwrap<K extends DesktopPluginCommand>(reply: PluginCommandResult<K>) {
    if (!reply.ok) {
      const conflicts = reply.code === 'PLUGIN_CONFLICT' ? reply.conflicts : undefined;
      const details = conflicts?.map(item => item.target + ' ↔ ' + item.enabled + '（' + item.reason + '）').join('、');
      throw new Error(`${reply.code}：${details || reply.message}`);
    }
    return reply.result;
  }

  async function request(projectRoot: string, operation: MarketplaceOperation): Promise<MarketplaceResult> {
    if (mock) {
      const reply = await mock({ ...operation, projectRoot, version: 1 });
      if (!reply.ok) throw new Error(reply.message);
      return { ...reply, source: 'mock' };
    }
    if (send && !projectRoot.trim()) throw new Error('请先选择工作区，再管理插件。');
    if (doctorProject !== projectRoot) {
      doctorProject = projectRoot;
      recentChecks = new Map();
    }
    const checks = recentChecks;
    const { action } = operation;
    const id = 'pluginId' in operation ? operation.pluginId : undefined;
    let warning: string | undefined;
    let config: PluginConfigResult | undefined;
    let logs: PluginLog[] | undefined;

    if (action === 'doctor') {
      const ids = id ? [id] : readList(await call(projectRoot, 'plugin_list', {})).map(item => item.manifest.id);
      const failures: string[] = [];
      for (const pluginId of ids) {
        const reply = await command(projectRoot, 'plugin_doctor', { id: pluginId });
        const doctor = reply.ok ? reply.result : reply.doctor;
        if (doctor) {
          if (doctor.id !== pluginId || !['pass', 'warn', 'fail'].includes(doctor.status)) invalid('plugin_doctor');
          checks.set(pluginId, checksOf(doctor));
        }
        if (!reply.ok) failures.push(`${pluginId} · ${reply.code}：${reply.message}`);
      }
      warning = failures.length ? failures.join('\n') : undefined;
    } else if (action === 'set-enabled') {
      const name = operation.enabled ? 'plugin_enable' : 'plugin_disable';
      const reply = await command(projectRoot, name, { id: operation.pluginId, ...(operation.switchConflicts && { switchConflicts: true }) });
      if (!reply.ok && reply.toggle?.workspaceUpdated) warning = reply.code + '：' + reply.message;
      else readRuntime(unwrap<typeof name>(reply), name);
    } else if (action === 'details') {
      config = await call(projectRoot, 'plugin_config_get', { id: operation.pluginId });
    } else if (action === 'save-config') {
      const saved: string[] = [];
      for (const [key, value] of Object.entries(operation.config)) {
        try {
          config = await call(projectRoot, 'plugin_config_set', { id: operation.pluginId, key, value });
          saved.push(key);
        } catch (error) {
          if (!saved.length) throw error;
          warning = `已保存 ${saved.length} 项，剩余配置未全部保存：${String(error)}`;
          config = await call(projectRoot, 'plugin_config_get', { id: operation.pluginId });
          break;
        }
      }
      config ??= await call(projectRoot, 'plugin_config_get', { id: operation.pluginId });
    } else if (action === 'clear-cache' || action === 'restart' || action === 'recover') {
      const name = action === 'clear-cache' ? 'plugin_cache_clear' : action === 'restart' ? 'plugin_restart' : 'plugin_recover';
      readRuntime(await call(projectRoot, name, { id: operation.pluginId }), name);
    } else if (action === 'logs') {
      const entries = await call(projectRoot, 'plugin_logs', { id: operation.pluginId, tail: 100 });
      if (!Array.isArray(entries)) invalid('plugin_logs');
      logs = [...entries].reverse().map((entry, index) => {
        if (!entry || typeof entry.timestamp !== 'string' || !['info', 'error'].includes(entry.level)
          || typeof entry.message !== 'string') invalid('plugin_logs');
        return { ...entry, id: String(index) };
      });
    } else if (action === 'sync-ai-tools') {
      throw new Error('插件协议 v1 未提供插件级 AI 工具同步。');
    }

    const list = readList(await call(projectRoot, 'plugin_list', {}));
    const status = await call(projectRoot, 'plugin_status', {});
    if (!status?.kpis || !['total', 'idle', 'running', 'degraded', 'circuit_open', 'disabled', 'cacheBytes'].every(
      key => Number.isFinite(status.kpis[key as keyof typeof status.kpis]),
    ) || !Array.isArray(status.plugins) || !Array.isArray(status.recentInvocations)) invalid('plugin_status');
    const states = new Map(status.plugins.map(state => [state.id, readRuntime(state, 'plugin_status')]));
    const names = new Map(list.map(({ manifest }) => [manifest.id, manifest.name]));
    const plugins = list.map((item): PluginEntry => {
      const { manifest } = item;
      const state = states.get(manifest.id) ?? invalid('plugin_status');
      if (!item.doctor) checks.delete(manifest.id);
      const plugin: MarketplacePlugin = {
        id: manifest.id, name: manifest.name, description: manifest.description, version: manifest.version,
        category: item.category, icon: categoryIcons[manifest.category], enabled: item.enabled,
        recommended: item.recommended, recommendation: item.matchedStacks.join(' · '), mode: state.runtimeMode,
        status: state.status, lastError: state.lastError,
        statusDetail: state.lastError?.message, navSlot: manifest.navSlot ?? (manifest.workspaceRoute &&
          !Object.hasOwn(routePages, manifest.workspaceRoute.routeId) ? {
            title: manifest.workspaceRoute.label, route: manifest.workspaceRoute.routeId,
          } : undefined), conflictsWith: manifest.conflictsWith,
        latestMs: state.lastLatencyMs, p50Ms: state.p50LatencyMs, cacheBytes: state.cacheBytes,
        doctor: checks.get(manifest.id) ?? [], doctorStatus: item.doctor?.status,
      };
      if (manifest.uiSurface !== 'workspace-page') return { ...plugin, uiSurface: manifest.uiSurface };
      return {
        ...plugin, uiSurface: 'workspace-page', icon: manifest.workspaceRoute.icon,
        workspacePage: Object.hasOwn(routePages, manifest.workspaceRoute.routeId) ? routePages[manifest.workspaceRoute.routeId]! : null,
      };
    });
    let details: PluginDetails | undefined;
    if (action === 'details' || action === 'save-config') {
      const item = list.find(entry => entry.manifest.id === id) ?? invalid('plugin_list');
      if (!config || config.id !== id || !config.values || typeof config.values !== 'object' || Array.isArray(config.values)) {
        invalid('plugin_config_get');
      }
      const configSchema = [...(item.manifest.configSchema ?? [])];
      const values: PluginConfig = {};
      for (const field of configSchema) {
        const value = config.values[field.key];
        if (isPluginConfigValue(field.type, value)) values[field.key] = field.secret ? PLUGIN_SECRET_MASK : value;
      }
      details = {
        configSchema, config: values, cachePath: states.get(item.manifest.id)!.cachePath,
        capabilities: (item.manifest.capabilities ?? []).map(entry => typeof entry === 'string' ? entry : `${entry.kind} · ${entry.name}`),
      };
    }
    for (const plugin of plugins) plugin.conflictNotice = conflictNotice(plugin, plugins);
    const calls: PluginCall[] = [...status.recentInvocations].reverse().map((entry, index) => {
      if (!entry || typeof entry.timestamp !== 'string' || typeof entry.caller !== 'string'
        || typeof entry.toolName !== 'string' || typeof entry.pluginId !== 'string'
        || typeof entry.summary !== 'string' || !Number.isFinite(entry.durationMs) || !['success', 'failed', 'blocked'].includes(entry.status)) invalid('plugin_status');
      return {
        id: String(index), timestamp: entry.timestamp, caller: entry.caller, pluginName: names.get(entry.pluginId) ?? entry.pluginId,
        tool: entry.toolName, durationMs: entry.durationMs, status: entry.status === 'failed' ? 'failure' : entry.status, summary: entry.summary,
      };
    });
    return {
      ok: true, version: 1, source: 'ipc', details, logs, warning,
      snapshot: { plugins, calls, stack: [...new Set(list.flatMap(item => item.matchedStacks))], kpis: status.kpis },
    };
  }

  async function routePluginStates(projectRoot: string) {
    const list = readList(await call(projectRoot, 'plugin_list', {}));
    return ['ai-harness', 'frontend-diagnostics', 'git-safety', 'port-radar'].map(id =>
      [id, list.some(item => item.manifest.id === id && item.enabled)] as const);
  }

  const sentry = (root: string, action: string, input?: Record<string, string>) =>
    call(root, 'plugin_sentry', { id: 'sentry-observability', action, input });
  return { request, native, routePluginStates, sentry };
}

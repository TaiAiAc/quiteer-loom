import { invoke, isTauri } from '@tauri-apps/api/core';
import { createMarketplaceMock } from './pluginMarketplaceMock';

export const categories = ['需求与设计', '代码智能', '文档', '数据库', '多端验证', '诊断与运维'] as const;
export type PluginCategory = typeof categories[number];
export type UiSurface = 'toggle' | 'drawer' | 'workspace-page';
export type RuntimeMode = 'in-process' | 'external-cli' | 'mcp-bridge' | 'daemon-sidecar';
export type RuntimeStatus = 'running' | 'idle' | 'degraded' | 'circuit-open';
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
  statusDetail?: string;
  latestMs: number | null;
  p50Ms: number | null;
  cacheBytes: number;
  doctor: DoctorCheck[];
}

export type PluginEntry = MarketplacePlugin & (
  | { uiSurface: 'toggle' }
  | { uiSurface: 'drawer' }
  | { uiSurface: 'workspace-page'; workspacePage: WorkspacePage }
);

export interface PluginDetails {
  configSchema: ConfigField[];
  config: PluginConfig;
  cachePath: string;
  aiTools: { name: string; status: 'synced' | 'pending' | 'unavailable' }[];
  readOnlyTools: string[];
}

export interface PluginCall {
  id: string;
  timestamp: string;
  caller: string;
  pluginName: string;
  tool: string;
  durationMs: number;
  status: 'success' | 'failure';
}

export interface PluginLog {
  id: string;
  timestamp: string;
  level: 'info' | 'warning' | 'error';
  message: string;
}

export interface MarketplaceSnapshot {
  plugins: PluginEntry[];
  calls: PluginCall[];
  stack: string[];
  isolationProtected: boolean;
}

type PluginMutation =
  | { action: 'set-enabled'; pluginId: string; enabled: boolean }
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
export type MarketplaceTransport = (request: MarketplaceRequest) => Promise<MarketplaceReply>;
export type MarketplaceResult = Extract<MarketplaceReply, { ok: true }> & { source: 'ipc' | 'mock' };

export const MARKETPLACE_COMMAND = 'plugin_marketplace';

function isMissingCommand(error: unknown): boolean {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    return error.code === 'COMMAND_NOT_FOUND';
  }
  const message = error instanceof Error ? error.message : String(error);
  return message.trim().toLowerCase() === 'command plugin_marketplace not found';
}

export function createPluginMarketplaceApi(
  transport: MarketplaceTransport | null = isTauri()
    ? request => invoke<MarketplaceReply>(MARKETPLACE_COMMAND, { request })
    : null,
) {
  const mock = createMarketplaceMock();
  let ipcAvailable: boolean | undefined;

  return {
    async request(projectRoot: string, operation: MarketplaceOperation): Promise<MarketplaceResult> {
      const request = { ...operation, projectRoot, version: 1 as const };
      let reply: MarketplaceReply;
      let source: MarketplaceResult['source'] = 'ipc';
      // Probe on every snapshot so a desktop restart/update can reconnect without UI changes.
      // Only an absent command permits simulation. Real operation failures stay visible.
      if (transport && (ipcAvailable !== false || operation.action === 'snapshot')) {
        try {
          reply = await transport(request);
          ipcAvailable = true;
        } catch (error) {
          if (!isMissingCommand(error) || ipcAvailable === true) throw error;
          ipcAvailable = false;
          reply = await mock(request);
          source = 'mock';
        }
      } else {
        reply = await mock(request);
        source = 'mock';
      }
      if (reply?.ok === false) throw new Error(reply.message);
      if (reply?.ok !== true || reply.version !== 1 || !Array.isArray(reply.snapshot?.plugins)
        || !Array.isArray(reply.snapshot?.calls) || !Array.isArray(reply.snapshot?.stack)
        || (['details', 'save-config', 'sync-ai-tools'].includes(operation.action) && !reply.details)
        || (operation.action === 'logs' && !Array.isArray(reply.logs))) {
        throw new Error('插件中心 IPC 响应与 v1 契约不匹配。');
      }
      return { ...reply, source };
    },
  };
}

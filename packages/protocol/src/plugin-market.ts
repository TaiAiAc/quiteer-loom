/** Version 1 of the plugin market contract. Legacy source manifests remain supported. */
export const LOOM_PLUGIN_CATEGORIES = [
  'collaboration', 'ai-knowledge', 'dev-diagnostics', 'dev-ops',
] as const;
export const LOOM_PLUGIN_RUNTIME_MODES = ['in-process', 'external-cli', 'mcp-bridge', 'daemon-sidecar'] as const;
export type LoomPluginCategory = typeof LOOM_PLUGIN_CATEGORIES[number];
export type LoomPluginRuntimeMode = typeof LOOM_PLUGIN_RUNTIME_MODES[number];
export type PluginConfigValue = string | number | boolean;

interface PluginConfigFieldBase {
  key: string;
  label: string;
  required?: boolean;
}

export type PluginConfigField = PluginConfigFieldBase & (
  | { type: 'string'; secret: true; default?: never }
  | { type: 'string'; secret?: false; default?: string }
  | { type: 'number'; secret?: false; default?: number }
  | { type: 'boolean'; secret?: false; default?: boolean }
);

export interface PluginCapability {
  kind: 'cli' | 'mcp' | 'hook';
  name: string;
}

export interface PluginWorkspaceRoute {
  routeId: string;
  label: string;
  icon: string;
}

interface LoomPluginMetadata {
  manifestVersion: 1;
  id: string;
  name: string;
  version: string;
  description: string;
  category: LoomPluginCategory;
  tags: readonly string[];
  recommendedForStacks: readonly string[];
  runtimeMode: LoomPluginRuntimeMode;
  capabilities?: readonly (PluginCapability | string)[];
  conflictsWith?: readonly string[];
  readonly?: boolean;
  navSlot?: { title: string; route: string };
  mcpServer?: { command: string; args: string[] };
  skills?: readonly { name: string; description: string; instructions: string }[];
}

export type LoomPluginManifest = LoomPluginMetadata & (
  | { uiSurface: 'toggle'; configSchema?: readonly PluginConfigField[]; workspaceRoute?: never }
  | { uiSurface: 'drawer'; configSchema: readonly PluginConfigField[]; workspaceRoute?: never }
  | { uiSurface: 'workspace-page'; configSchema?: readonly PluginConfigField[]; workspaceRoute: PluginWorkspaceRoute }
);

export type PluginDoctorStatus = 'pass' | 'warn' | 'fail';

export interface PluginDoctorCheck {
  key: string;
  label: string;
  status: PluginDoctorStatus;
  version?: string;
  detail?: string;
  installCmd?: string;
}

export interface PluginDoctorResult {
  id: string;
  status: PluginDoctorStatus;
  checks: readonly PluginDoctorCheck[];
}

export type PluginRuntimeStatus = 'idle' | 'running' | 'degraded' | 'circuit_open' | 'disabled';
export type PluginErrorCode =
  | 'INVALID_PLUGIN_REQUEST'
  | 'INVALID_PLUGIN_MANIFEST'
  | 'PLUGIN_NOT_FOUND'
  | 'PLUGIN_DISABLED'
  | 'PLUGIN_CONFLICT'
  | 'PLUGIN_BUSY'
  | 'PLUGIN_CIRCUIT_OPEN'
  | 'PLUGIN_TIMEOUT'
  | 'PLUGIN_PROCESS_EXIT'
  | 'PLUGIN_CALL_FAILED'
  | 'PLUGIN_DOCTOR_FAILED'
  | 'PLUGIN_CONFIG_INVALID'
  | 'PLUGIN_STORAGE_UNSAFE'
  | 'PLUGIN_STORAGE_ERROR'
  | 'PLUGIN_RUNTIME_UNAVAILABLE';

export interface PluginFailure {
  conflicts?: { target: string; enabled: string; reason: string }[];
  code: PluginErrorCode;
  message: string;
  incomplete: true;
}

export interface PluginRuntimeState {
  /** Persisted setting, independent of runtime health. Absent if settings could not be read. */
  enabled?: boolean;
  id: string;
  status: PluginRuntimeStatus;
  runtimeMode: LoomPluginRuntimeMode;
  lastLatencyMs: number | null;
  p50LatencyMs: number | null;
  cacheBytes: number;
  cachePath: string;
  consecutiveFailures: number;
  lastError: PluginFailure | null;
}

export interface PluginInvocation {
  timestamp: string;
  pluginId: string;
  toolName: string;
  caller: string;
  durationMs: number;
  status: 'success' | 'failed' | 'blocked';
  summary: string;
}

export interface PluginLogEntry {
  timestamp: string;
  level: 'info' | 'error';
  message: string;
  code?: PluginErrorCode;
}

export interface PluginListItem {
  manifest: LoomPluginManifest;
  category: LoomPluginCategory;
  enabled: boolean;
  /** Latest explicit doctor result. Null until a check has run in this workspace. */
  doctor: { status: PluginDoctorStatus; pass: number; warn: number; fail: number } | null;
  recommended: boolean;
  matchedStacks: readonly string[];
}

export interface PluginStatusResult {
  kpis: Record<PluginRuntimeStatus | 'total' | 'cacheBytes', number>;
  plugins: readonly PluginRuntimeState[];
  recentInvocations: readonly PluginInvocation[];
}

export interface PluginConfigResult {
  id: string;
  values: Readonly<Record<string, PluginConfigValue>>;
}

type PluginCommand<Args, Result> = { args: Args; result: Result };
type ById = { id: string };

/** Pass projectRoot alongside args to the Tauri command named by each key. */
export interface PluginCommands {
  plugin_list: PluginCommand<Record<never, never>, readonly PluginListItem[]>;
  plugin_cli: PluginCommand<ById & { args: string[] }, Record<string, unknown>>;
  plugin_mcp: PluginCommand<ById & { request: object }, Record<string, unknown>>;
  plugin_sentry: PluginCommand<ById & { action: string; input?: Record<string, string> }, {
    issues?: { id: string; project: string; title: string }[]; packet?: object; markdown?: string;
  }>;
  plugin_schema: PluginCommand<ById & { objectType?: string; pattern?: string }, { results: Record<string, string>[]; truncated: boolean }>;
  plugin_doctor: PluginCommand<ById, PluginDoctorResult>;
  plugin_enable: PluginCommand<ById & { switchConflicts?: boolean }, PluginRuntimeState>;
  plugin_disable: PluginCommand<ById, PluginRuntimeState>;
  plugin_config_get: PluginCommand<ById, PluginConfigResult>;
  plugin_config_set: PluginCommand<ById & { key: string; value: PluginConfigValue }, PluginConfigResult>;
  plugin_cache_clear: PluginCommand<ById, PluginRuntimeState>;
  plugin_status: PluginCommand<Record<never, never>, PluginStatusResult>;
  plugin_logs: PluginCommand<ById & { tail?: number }, readonly PluginLogEntry[]>;
  plugin_restart: PluginCommand<ById, PluginRuntimeState>;
  plugin_recover: PluginCommand<ById, PluginRuntimeState>;
}

export type PluginCommandName = keyof PluginCommands;
export interface PluginToggleOutcome {
  workspaceUpdated: boolean;
  enabled: boolean | null;
  harnessSync: 'not_started' | 'not_required' | 'completed' | 'failed';
}

export type PluginCommandResult<K extends PluginCommandName> = (
  | { ok: true; result: PluginCommands[K]['result'] }
  | ({ ok: false; doctor?: PluginDoctorResult } & PluginFailure)
) & { toggle?: PluginToggleOutcome };

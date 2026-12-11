import {
  LOOM_PLUGIN_CATEGORIES, LOOM_PLUGIN_RUNTIME_MODES,
} from './plugin-market.js';
import type {
  LoomPluginManifest, PluginConfigField, PluginConfigValue, PluginDoctorCheck, PluginErrorCode, PluginFailure,
} from './plugin-market.js';

const ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const KEY = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(?:0|[1-9]\d*|\d*[a-zA-Z-][a-zA-Z0-9-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][a-zA-Z0-9-]*))*)?(?:\+[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*)?$/;
export const PLUGIN_SECRET_MASK = '********';

export class PluginError extends Error {
  readonly incomplete = true;

  constructor(readonly code: PluginErrorCode, message: string) {
    super(message);
    this.name = 'PluginError';
  }

  failure(): PluginFailure {
    return { code: this.code, message: this.message, incomplete: true };
  }
}

export function isPluginId(value: unknown): value is string {
  return typeof value === 'string' && ID.test(value)
    && !/^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])$/.test(value);
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function text(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function oneOf(values: readonly string[], value: unknown): boolean {
  return typeof value === 'string' && values.includes(value);
}

function uniqueStrings(value: unknown): boolean {
  return Array.isArray(value) && value.every(text) && new Set(value).size === value.length;
}

function hasOnly(value: Record<string, unknown>, keys: string[]): boolean {
  return Object.keys(value).every((key) => keys.includes(key));
}

function check(condition: unknown, field: string): asserts condition {
  if (!condition) throw new PluginError('INVALID_PLUGIN_MANIFEST', `Invalid manifest field: ${field}.`);
}

export function isPluginConfigValue(type: PluginConfigField['type'], value: unknown): value is PluginConfigValue {
  return typeof value === type && (type !== 'number' || Number.isFinite(value));
}

const legacyCategories = {
  requirements: 'collaboration',
  'code-intel': 'ai-knowledge',
  docs: 'ai-knowledge',
  database: 'dev-diagnostics',
  verify: 'dev-diagnostics',
  diagnostics: 'dev-diagnostics',
  'security-ops': 'dev-ops',
} as const;

export function parseLoomPluginManifest(value: unknown): LoomPluginManifest {
  check(object(value), 'manifest');
  check(hasOnly(value, ['manifestVersion', 'id', 'name', 'version', 'description', 'category', 'tags',
    'recommendedForStacks', 'runtimeMode', 'uiSurface', 'workspaceRoute', 'configSchema', 'capabilities']), 'manifest keys');
  check(value.manifestVersion === 1, 'manifestVersion');
  check(isPluginId(value.id), 'id');
  check(text(value.name), 'name');
  check(text(value.version) && SEMVER.test(value.version), 'version');
  check(text(value.description), 'description');
  const declared = value.category;
  const category = oneOf(LOOM_PLUGIN_CATEGORIES, declared)
    ? declared
    : (typeof declared === 'string' && Object.hasOwn(legacyCategories, declared)
      ? legacyCategories[declared as keyof typeof legacyCategories] : 'dev-diagnostics');
  check(uniqueStrings(value.tags), 'tags');
  check(uniqueStrings(value.recommendedForStacks)
    && (value.recommendedForStacks as string[]).every((stack) => ID.test(stack)), 'recommendedForStacks');
  check(oneOf(LOOM_PLUGIN_RUNTIME_MODES, value.runtimeMode), 'runtimeMode');
  check(oneOf(['toggle', 'drawer', 'workspace-page'], value.uiSurface), 'uiSurface');
  if (value.uiSurface === 'workspace-page') {
    const route = value.workspaceRoute;
    check(object(route) && hasOnly(route, ['routeId', 'label', 'icon'])
      && isPluginId(route.routeId) && text(route.label) && text(route.icon), 'workspaceRoute');
  } else {
    check(value.workspaceRoute === undefined, 'workspaceRoute');
  }
  if (value.configSchema !== undefined || value.uiSurface === 'drawer') {
    check(Array.isArray(value.configSchema), 'configSchema');
    const keys = new Set<string>();
    for (const field of value.configSchema) {
      check(object(field) && hasOnly(field, ['key', 'label', 'type', 'required', 'default', 'secret'])
        && text(field.key) && KEY.test(field.key) && field.key !== 'constructor' && !keys.has(field.key)
        && text(field.label) && oneOf(['string', 'number', 'boolean'], field.type)
        && (field.required === undefined || typeof field.required === 'boolean')
        && (field.secret === undefined || typeof field.secret === 'boolean'), 'configSchema field');
      if (field.secret) {
        check(field.type === 'string' && field.default === undefined, 'secret field');
      } else if (field.default !== undefined) {
        check(isPluginConfigValue(field.type as PluginConfigField['type'], field.default), 'configSchema default');
      }
      keys.add(field.key);
    }
  }
  check(Array.isArray(value.capabilities), 'capabilities');
  const capabilities = new Set<string>();
  for (const capability of value.capabilities) {
    check(object(capability) && hasOnly(capability, ['kind', 'name'])
      && oneOf(['cli', 'mcp', 'hook'], capability.kind) && text(capability.name), 'capability');
    const key = `${capability.kind}:${capability.name}`;
    check(!capabilities.has(key), 'duplicate capability');
    capabilities.add(key);
  }
  return structuredClone({ ...value, category }) as unknown as LoomPluginManifest;
}

export function parsePluginDoctorChecks(value: unknown): PluginDoctorCheck[] {
  const keys = new Set<string>();
  if (!Array.isArray(value) || !value.length || value.some((item: unknown) => {
    if (!object(item) || !hasOnly(item, ['key', 'label', 'status', 'version', 'detail', 'installCmd'])
      || !text(item.key) || !KEY.test(item.key) || keys.has(item.key)
      || !text(item.label) || !oneOf(['pass', 'warn', 'fail'], item.status)
      || ['version', 'detail', 'installCmd'].some((key) => item[key] !== undefined && !text(item[key]))) return true;
    keys.add(item.key);
    return false;
  })) {
    throw new PluginError('PLUGIN_DOCTOR_FAILED', 'The plugin returned invalid doctor checks.');
  }
  return structuredClone(value);
}

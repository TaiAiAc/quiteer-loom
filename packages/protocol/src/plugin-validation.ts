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

  constructor(readonly code: PluginErrorCode, message: string, readonly conflicts?: PluginFailure['conflicts']) {
    super(message);
    this.name = 'PluginError';
  }

  failure(): PluginFailure {
    return { code: this.code, message: this.message, incomplete: true, ...(this.conflicts && { conflicts: this.conflicts }) };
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
    'recommendedForStacks', 'runtimeMode', 'uiSurface', 'workspaceRoute', 'configSchema', 'capabilities', 'conflictsWith', 'readonly', 'navSlot', 'skills', 'mcpServer']), 'manifest keys');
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
  const id = value.id;
  const routeInNamespace = (route: unknown) => typeof route === 'string' && (route === id ||
    (route.startsWith(id + '/') && route.slice(id.length + 1).split('/').every(isPluginId)));
  if (value.navSlot !== undefined) {
    check(object(value.navSlot) && hasOnly(value.navSlot, ['title', 'route']) && text(value.navSlot.title)
      && routeInNamespace(value.navSlot.route), 'navSlot');
  }
  if (value.conflictsWith !== undefined) check(uniqueStrings(value.conflictsWith)
    && (value.conflictsWith as unknown[]).every(other => isPluginId(other) && other !== id), 'conflictsWith');
  check(value.readonly === undefined || typeof value.readonly === 'boolean', 'readonly');
  if (value.mcpServer !== undefined) {
    const server = value.mcpServer;
    check(object(server) && hasOnly(server, ['command', 'args']) && text(server.command)
      && Array.isArray(server.args) && server.args.every(arg => typeof arg === 'string'), 'mcpServer');
  }
  if (value.skills !== undefined) {
    check(Array.isArray(value.skills) && value.skills.every(skill => object(skill) && hasOnly(skill, ['name', 'description', 'instructions'])
      && text(skill.name) && skill.name.startsWith(id + '_') && /^[a-z0-9_-]+$/.test(skill.name)
      && text(skill.description) && text(skill.instructions)), 'skills');
    check(uniqueStrings(value.skills.map(skill => skill.name)), 'duplicate skill');
  }
  if (value.uiSurface === 'workspace-page') {
    const route = value.workspaceRoute;
    check(object(route) && hasOnly(route, ['routeId', 'label', 'icon'])
      && routeInNamespace(route.routeId) && text(route.label) && text(route.icon), 'workspaceRoute');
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
  check(value.capabilities === undefined || Array.isArray(value.capabilities), 'capabilities');
  const capabilities = new Set<string>();
  for (const capability of value.capabilities ?? []) {
    if (typeof capability === 'string') {
      check(text(capability) && !capabilities.has(capability), 'capabilities');
      capabilities.add(capability);
      continue;
    }
    check(object(capability) && hasOnly(capability, ['kind', 'name'])
      && oneOf(['cli', 'mcp', 'hook'], capability.kind) && text(capability.name), 'capability');
    if (capability.kind === 'mcp') check((capability.name === id || capability.name.startsWith(id + '_'))
      && /^[a-z0-9_-]+$/.test(capability.name), 'MCP namespace: ' + capability.name);
    if (capability.kind === 'cli') check((capability.name === id || capability.name.startsWith(id + ' '))
      && /^[a-z0-9_-]+(?: [a-z0-9_-]+)*$/.test(capability.name), 'CLI namespace: ' + capability.name);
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

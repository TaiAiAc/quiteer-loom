import type {
  LoomPluginManifest, PluginConfigResult, PluginConfigValue, PluginDoctorResult, PluginErrorCode, PluginFailure,
  PluginInvocation, PluginListItem, PluginLogEntry, PluginRuntimeState, PluginStatusResult,
} from './plugin-market.js';
import {
  isPluginConfigValue, parseLoomPluginManifest, parsePluginDoctorChecks, PLUGIN_SECRET_MASK, PluginError,
} from './plugin-validation.js';

export interface PluginRuntimeContext {
  cachePath: string;
  config: Readonly<Record<string, PluginConfigValue>>;
  signal: AbortSignal;
}

export interface PluginRuntimeAdapter {
  doctor(ctx: PluginRuntimeContext): Promise<unknown>;
  restart?(ctx: PluginRuntimeContext): Promise<void>;
}

export interface PluginSettings {
  enabled: boolean;
  values: Readonly<Record<string, PluginConfigValue>>;
  failures?: number;
  statusFailure?: boolean;
}

export interface PluginStorage {
  read(id: string, enabledByDefault: boolean): PluginSettings;
  write(id: string, settings: PluginSettings): void;
  writeFailures?(id: string, settings: PluginSettings): void;
  cachePath(id: string): string;
  ensureCache(id: string): string;
  ensureCacheAsync?(id: string): Promise<string>;
  measureCacheAsync?(id: string): Promise<number>;
  measureCache(id: string): number;
  clearCache(id: string): void;
}

interface Runtime {
  manifest: LoomPluginManifest;
  adapter: PluginRuntimeAdapter;
  enabledByDefault: boolean;
  active?: AbortController;
  open: boolean;
  failures: number;
  lastError: PluginFailure | null;
  doctor: PluginListItem['doctor'];
  latencies: number[];
  logs: PluginLogEntry[];
}

const messages: Partial<Record<PluginErrorCode, string>> = {
  PLUGIN_TIMEOUT: 'Plugin invocation timed out.',
  PLUGIN_STORAGE_UNSAFE: 'Unsafe plugin cache path.',
  PLUGIN_STORAGE_ERROR: 'Plugin storage error.',
  PLUGIN_PROCESS_EXIT: 'Plugin process exited unexpectedly.',
  PLUGIN_CALL_FAILED: 'Plugin invocation failed.',
  PLUGIN_RUNTIME_UNAVAILABLE: 'Plugin runtime adapter could not be loaded.',
  PLUGIN_DOCTOR_FAILED: 'One or more plugin doctor checks failed.',
};

export class PluginDoctorError extends PluginError {
  constructor(readonly doctor: PluginDoctorResult) {
    super('PLUGIN_DOCTOR_FAILED', 'One or more plugin doctor checks failed.');
  }
}

function append<T>(buffer: T[], entry: T, limit: number): void {
  if (buffer.length === limit) buffer.shift();
  buffer.push(entry);
}

export class PluginRuntimeManager {
  private readonly plugins = new Map<string, Runtime>();
  private readonly invocations: PluginInvocation[] = [];

  constructor(
    private readonly storage: PluginStorage,
    private readonly options: { threshold?: number; timeoutMs?: number } = {},
  ) {}

  private readonly claims = new Set<string>();

  register(manifest: unknown, adapter: PluginRuntimeAdapter, enabledByDefault = false): void {
    const parsed = parseLoomPluginManifest(manifest);
    if (this.plugins.has(parsed.id)) throw new PluginError('INVALID_PLUGIN_MANIFEST', 'Duplicate plugin id.');
    const claims = new Set((parsed.capabilities ?? []).flatMap(cap =>
      typeof cap === 'string' ? [] : [cap.kind + ':' + cap.name]));
    for (const route of [parsed.navSlot?.route, parsed.workspaceRoute?.routeId]) {
      if (route) claims.add('route:' + route);
    }
    for (const skill of parsed.skills ?? []) claims.add('skill:' + skill.name);
    for (const claim of claims) {
      if (this.claims.has(claim)) throw new PluginError('INVALID_PLUGIN_MANIFEST', 'Duplicate registration: ' + claim);
    }
    const settings = this.storage.read(parsed.id, enabledByDefault);
    const failures = settings.statusFailure ? 0 : settings.failures ?? 0;
    for (const claim of claims) this.claims.add(claim);
    this.plugins.set(parsed.id, {
      manifest: parsed, adapter, enabledByDefault, open: failures >= (this.options.threshold ?? 3), failures, lastError: null,
      doctor: null, latencies: [], logs: [],
    });
  }

  has(id: string): boolean {
    return this.plugins.has(id);
  }

  abortActive(): void {
    for (const plugin of this.plugins.values()) plugin.active?.abort();
  }

  private get(id: string): Runtime {
    const plugin = this.plugins.get(id);
    if (!plugin) throw new PluginError('PLUGIN_NOT_FOUND', 'Plugin is not registered.');
    return plugin;
  }

  private settings(plugin: Runtime): PluginSettings {
    return this.storage.read(plugin.manifest.id, plugin.enabledByDefault);
  }

  private refreshCircuit(plugin: Runtime): PluginSettings {
    const settings = this.settings(plugin);
    // Older daemons persisted cache probe errors as execution failures.
    const failures = settings.statusFailure ? 0 : settings.failures;
    if (failures !== undefined && failures !== plugin.failures) {
      plugin.failures = failures;
      plugin.open = plugin.failures >= (this.options.threshold ?? 3);
      plugin.lastError = plugin.failures ? new PluginError('PLUGIN_CALL_FAILED', 'Native plugin invocation failed.').failure() : null;
      this.log(plugin, 'Updated external failure count: ' + plugin.failures, plugin.lastError?.code);
    }
    return settings;
  }

  enabled(id: string): boolean {
    return this.settings(this.get(id)).enabled;
  }

  private config(plugin: Runtime, publicView: boolean): Record<string, PluginConfigValue> {
    const { values } = this.settings(plugin);
    const config: Record<string, PluginConfigValue> = Object.create(null);
    for (const field of plugin.manifest.configSchema ?? []) {
      const value = Object.hasOwn(values, field.key) ? values[field.key] : field.default;
      if (!isPluginConfigValue(field.type, value)) continue;
      config[field.key] = publicView && field.secret ? PLUGIN_SECRET_MASK : value;
    }
    return config;
  }

  configGet(id: string): PluginConfigResult {
    return { id, values: this.config(this.get(id), true) };
  }

  configSet(id: string, key: string, value: unknown, parseText = false): PluginConfigResult {
    const plugin = this.get(id);
    this.assertIdle(plugin);
    const field = plugin.manifest.configSchema?.find((item) => item.key === key);
    if (!field) throw new PluginError('PLUGIN_CONFIG_INVALID', 'Unknown configuration field.');
    if (parseText && typeof value === 'string') {
      if (field.type === 'boolean' && ['true', 'false'].includes(value)) value = value === 'true';
      else if (field.type === 'number' && /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(value)) value = Number(value);
    }
    if (!isPluginConfigValue(field.type, value) || (field.required && value === '')) {
      throw new PluginError('PLUGIN_CONFIG_INVALID', 'Value does not match the configuration schema.');
    }
    if (field.secret && value === PLUGIN_SECRET_MASK) {
      throw new PluginError('PLUGIN_CONFIG_INVALID', 'Enter the actual secret value.');
    }
    const settings = this.settings(plugin);
    this.storage.write(id, { ...settings, values: { ...settings.values, [key]: value } });
    plugin.doctor = null;
    return this.configGet(id);
  }

  list(stacks: ReadonlySet<string>): PluginListItem[] {
    return [...this.plugins.keys()].sort().map((id) => {
      const plugin = this.get(id);
      let enabled = false;
      try { enabled = this.settings(plugin).enabled; }
      catch (error) { if (!(error instanceof PluginError)) throw error; }
      const matchedStacks = plugin.manifest.recommendedForStacks.filter((stack) => stacks.has(stack));
      return {
        manifest: structuredClone(plugin.manifest), category: plugin.manifest.category, enabled,
        doctor: plugin.doctor && { ...plugin.doctor }, recommended: matchedStacks.length > 0, matchedStacks,
      };
    });
  }

  state(id: string, cacheBytes = this.storage.measureCache(id)): PluginRuntimeState {
    const plugin = this.get(id);
    const { enabled } = this.refreshCircuit(plugin);
    const ordered = [...plugin.latencies].sort((a, b) => a - b);
    return {
      id,
      enabled, status: !enabled ? 'disabled' : plugin.open ? 'circuit_open'
        : plugin.active && !plugin.active.signal.aborted ? 'running' : plugin.failures ? 'degraded' : 'idle',
      runtimeMode: plugin.manifest.runtimeMode, lastLatencyMs: plugin.latencies.at(-1) ?? null,
      p50LatencyMs: ordered[Math.ceil(ordered.length / 2) - 1] ?? null,
      cacheBytes, cachePath: this.storage.cachePath(id),
      consecutiveFailures: plugin.failures, lastError: plugin.lastError && { ...plugin.lastError },
    };
  }

  private unavailableState(id: string, error: unknown): PluginRuntimeState {
    const plugin = this.get(id);
    const failure = error instanceof PluginError ? error : new PluginError('PLUGIN_STORAGE_ERROR', 'Plugin status unavailable.');
    let enabled: boolean | undefined;
    try { enabled = this.refreshCircuit(plugin).enabled; }
    catch { /* Settings themselves are unavailable. Preserve the original read error. */ }
    return {
      id, enabled, status: enabled === false ? 'disabled' : plugin.open ? 'circuit_open' : 'degraded', runtimeMode: plugin.manifest.runtimeMode,
      lastLatencyMs: plugin.latencies.at(-1) ?? null, p50LatencyMs: null,
      cacheBytes: 0, cachePath: this.storage.cachePath(id), consecutiveFailures: plugin.failures,
      lastError: failure.failure(),
    };
  }

  async statusAsync(): Promise<PluginStatusResult> {
    const states = await Promise.all([...this.plugins.keys()].sort().map(async id => {
      try { return this.state(id, await this.storage.measureCacheAsync?.(id)); }
      catch (error) { return this.unavailableState(id, error); }
    }));
    return this.summarize(states);
  }

  status(): PluginStatusResult {
    return this.summarize([...this.plugins.keys()].sort().map(id => {
      try { return this.state(id); }
      catch (error) { return this.unavailableState(id, error); }
    }));
  }

  private summarize(plugins: PluginRuntimeState[]): PluginStatusResult {
    const kpis: PluginStatusResult['kpis'] = {
      total: plugins.length, idle: 0, running: 0, degraded: 0, circuit_open: 0, disabled: 0, cacheBytes: 0,
    };
    for (const plugin of plugins) {
      kpis[plugin.status]++;
      kpis.cacheBytes += plugin.cacheBytes;
    }
    return { kpis, plugins, recentInvocations: structuredClone(this.invocations) };
  }

  logs(id: string, tail = 100): PluginLogEntry[] {
    if (!Number.isInteger(tail) || tail < 0 || tail > 500) {
      throw new PluginError('INVALID_PLUGIN_REQUEST', 'Log tail must be between 0 and 500.');
    }
    const logs = this.get(id).logs;
    return tail ? structuredClone(logs.slice(-tail)) : [];
  }

  private log(plugin: Runtime, message: string, code?: PluginErrorCode): void {
    append(plugin.logs, { timestamp: new Date().toISOString(), level: code ? 'error' : 'info', message, code }, 500);
  }

  private assertIdle(plugin: Runtime): void {
    if (plugin.active) throw new PluginError('PLUGIN_BUSY', 'Plugin already has an invocation in progress.');
  }

  private conflicts(plugin: Runtime, allowSwitch: boolean) {
    const id = plugin.manifest.id;
    const blockers = [...this.plugins.values()].filter(other => other !== plugin &&
      (plugin.manifest.conflictsWith?.includes(other.manifest.id) || other.manifest.conflictsWith?.includes(id)) &&
      this.settings(other).enabled).sort((a, b) => a.manifest.id.localeCompare(b.manifest.id));
    if (blockers.length && !allowSwitch) {
      throw new PluginError('PLUGIN_CONFLICT', 'Enabled plugins conflict with ' + id, blockers.map(other => ({
        target: id, enabled: other.manifest.id, reason: 'conflictsWith',
      })));
    }
    return blockers;
  }

  enable(id: string, enabled: boolean, switchConflicts = false): PluginRuntimeState {
    const plugin = this.get(id);
    this.assertIdle(plugin);
    const blockers = enabled ? this.conflicts(plugin, switchConflicts) : [];
    for (const other of blockers) this.assertIdle(other);
    const target = this.settings(plugin);
    const disabled = new Map<string, PluginSettings>();
    try {
      for (const other of blockers) {
        const before = this.settings(other);
        this.storage.write(other.manifest.id, { ...before, enabled: false });
        disabled.set(other.manifest.id, before);
      }
      this.storage.write(id, { ...target, enabled });
    } catch (error) {
      for (const [other, settings] of disabled) this.storage.write(other, settings);
      throw error;
    }
    for (const other of blockers) this.log(other, 'Disabled by explicit switch to ' + id);
    this.log(plugin, enabled ? 'Plugin enabled.' : 'Plugin disabled.');
    // The write has committed. A cache probe failure is a health warning.
    try { return this.state(id); }
    catch (error) { return this.unavailableState(id, error); }
  }

  clearCache(id: string): PluginRuntimeState {
    const plugin = this.get(id);
    this.assertIdle(plugin);
    this.storage.clearCache(id);
    this.log(plugin, 'Plugin cache cleared.');
    return this.state(id);
  }

  private persistFailures(plugin: Runtime, failures: number): void {
    if (plugin.failures === failures) return;
    plugin.failures = failures;
    const settings = this.settings(plugin);
    const next = { ...settings, failures, statusFailure: false };
    if (this.storage.writeFailures) this.storage.writeFailures(plugin.manifest.id, next);
    else this.storage.write(plugin.manifest.id, next);
  }

  recordLifecycleFailure(id: string, error: unknown): void {
    if (error instanceof PluginError && ['PLUGIN_STORAGE_ERROR', 'PLUGIN_STORAGE_UNSAFE', 'PLUGIN_TIMEOUT',
      'PLUGIN_PROCESS_EXIT', 'PLUGIN_CALL_FAILED'].includes(error.code)) this.recordFailure(this.get(id), error);
  }

  private recordFailure(plugin: Runtime, failure: PluginError): void {
    const failures = plugin.failures + 1;
    plugin.open = failures >= (this.options.threshold ?? 3);
    plugin.lastError = failure.failure();
    try { this.persistFailures(plugin, failures); }
    catch { this.log(plugin, 'Could not persist circuit state.', 'PLUGIN_STORAGE_ERROR'); }
    if (plugin.open) this.log(plugin, 'Plugin circuit opened.', 'PLUGIN_CIRCUIT_OPEN');
  }

  private reset(plugin: Runtime): void {
    plugin.open = false;
    this.persistFailures(plugin, 0);
    plugin.lastError = null;
  }

  async recover(id: string): Promise<PluginRuntimeState> {
    const plugin = this.get(id);
    this.assertIdle(plugin);
    this.refreshCircuit(plugin);
    this.reset(plugin);
    this.log(plugin, 'Plugin circuit reset.');
    await this.doctor(id);
    return this.state(id);
  }

  async restart(id: string): Promise<PluginRuntimeState> {
    const plugin = this.get(id);
    this.assertIdle(plugin);
    if (!this.refreshCircuit(plugin).enabled) throw new PluginError('PLUGIN_DISABLED', 'Plugin is disabled.');
    if (plugin.open) throw new PluginError('PLUGIN_CIRCUIT_OPEN', 'Recover the plugin first.');
    plugin.latencies = [];
    plugin.doctor = null;
    if (plugin.adapter.restart) {
      await this.execute(id, 'restart', 'runtime', plugin.adapter.restart.bind(plugin.adapter), { monitor: false });
    }
    this.reset(plugin);
    this.log(plugin, 'Plugin runtime restarted.');
    return this.state(id);
  }

  async doctor(id: string): Promise<PluginDoctorResult> {
    const plugin = this.get(id);
    return this.execute(id, 'doctor', 'operator', async (ctx) => {
      const secrets = (plugin.manifest.configSchema ?? []).filter((field) => field.secret)
        .map((field) => ctx.config[field.key]).filter((value): value is string => typeof value === 'string' && Boolean(value))
        .sort((a, b) => b.length - a.length);
      const mask = (text: string) => secrets.reduce((value, secret) => value.replaceAll(secret, PLUGIN_SECRET_MASK), text);
      const output = await plugin.adapter.doctor(ctx);
      ctx.signal.throwIfAborted();
      const checks = parsePluginDoctorChecks(output).map((check) => ({
        key: mask(check.key), label: mask(check.label), status: check.status,
        version: check.version && mask(check.version), detail: check.detail && mask(check.detail),
        installCmd: check.installCmd && mask(check.installCmd),
      }));
      const summary = { pass: 0, warn: 0, fail: 0 };
      for (const check of checks) summary[check.status]++;
      const status = summary.fail ? 'fail' : summary.warn ? 'warn' : 'pass';
      plugin.doctor = { status, ...summary };
      const result = { id, status, checks } satisfies PluginDoctorResult;
      if (status === 'fail') throw new PluginDoctorError(result);
      return result;
    }, { allowDisabled: true, monitor: false });
  }

  /** Adapters execute plugin code across a process boundary and honor the abort signal. */
  async execute<T>(
    id: string, toolName: string, caller: string, run: (ctx: PluginRuntimeContext) => Promise<T>,
    options: { allowDisabled?: boolean; monitor?: boolean; timeoutMs?: number; countFailure?: (error: unknown) => boolean } = {},
  ): Promise<T> {
    const plugin = this.get(id);
    const start = performance.now();
    const timestamp = new Date().toISOString();
    const record = (status: PluginInvocation['status'], summary: string) => {
      if (options.monitor === false) return;
      append(this.invocations, {
        timestamp, pluginId: id, toolName, caller, durationMs: Math.round(performance.now() - start), status, summary,
      }, 50);
    };
    try {
      if (!this.refreshCircuit(plugin).enabled && !options.allowDisabled) throw new PluginError('PLUGIN_DISABLED', 'Plugin is disabled.');
      if (!options.allowDisabled) this.conflicts(plugin, false);
      if (plugin.open) throw new PluginError('PLUGIN_CIRCUIT_OPEN', 'Plugin circuit is open. Recover it before retrying.');
      this.assertIdle(plugin);
    } catch (error) {
      if (error instanceof PluginError) record('blocked', error.message);
      throw error;
    }

    const config = this.config(plugin, false);
    if (!options.allowDisabled && plugin.manifest.configSchema?.some((field) =>
      field.required && (!Object.hasOwn(config, field.key) || config[field.key] === ''))) {
      throw new PluginError('PLUGIN_CONFIG_INVALID', 'Required plugin configuration is missing.');
    }
    const controller = new AbortController();
    plugin.active = controller;
    const timeoutMs = Math.min(options.timeoutMs ?? 30_000, this.options.timeoutMs ?? 30_000, 30_000);
    const operation = Promise.resolve().then(async () => {
      const cachePath = this.storage.ensureCacheAsync ? await this.storage.ensureCacheAsync(id) : this.storage.ensureCache(id);
      controller.signal.throwIfAborted();
      if (performance.now() - start >= timeoutMs) throw new PluginError('PLUGIN_TIMEOUT', messages.PLUGIN_TIMEOUT!);
      return run({ config, cachePath, signal: controller.signal });
    });
    const release = () => { plugin.active = undefined; };
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new PluginError('PLUGIN_TIMEOUT', messages.PLUGIN_TIMEOUT!));
          controller.abort();
        }, timeoutMs);
      });
      const result = await Promise.race([timeout, operation]);
      this.reset(plugin);
      this.log(plugin, 'Plugin invocation completed.');
      record('success', 'Plugin invocation completed.');
      return result;
    } catch (error) {
      const code = error instanceof PluginError && Object.hasOwn(messages, error.code) ? error.code : 'PLUGIN_CALL_FAILED';
      const failure = new PluginError(code, messages[code]!);
      if (options.countFailure?.(error) !== false) this.recordFailure(plugin, failure);
      this.log(plugin, failure.message, code);
      record('failed', failure.message);
      throw error instanceof PluginDoctorError ? error : failure;
    } finally {
      clearTimeout(timer);
      // A timed-out process still owns its cache until the adapter confirms it has stopped.
      if (controller.signal.aborted) void operation.then(release, release);
      else release();
      append(plugin.latencies, Math.round(performance.now() - start), 100);
    }
  }
}

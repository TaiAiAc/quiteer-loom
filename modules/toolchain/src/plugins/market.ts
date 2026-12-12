import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  isPluginId, parseLoomPluginManifest, PluginDoctorError, PluginError, PluginRuntimeManager,
} from '@shadow/protocol';
import type { PluginCommandName, PluginCommandResult, PluginDoctorCheck, PluginRuntimeAdapter, PluginRuntimeContext } from '@shadow/protocol';
import { migrateFeishuCache } from '../../runtime/task-archive-paths.mjs';
import type { ShadowWorkspace } from '../workspace/shadow-workspace.js';
import { doctorFeishu, FEISHU_MANIFEST, FEISHU_PLUGIN_ID, runFeishuCommand } from './feishu-adapter.js';
import { runPluginProcess } from './process.js';
import { AI_HARNESS_ID, AI_HARNESS_MANIFEST, loadAiHarness } from './ai-harness-adapter.js';
import {
  FRONTEND_DIAGNOSTICS_ID, FRONTEND_DIAGNOSTICS_MANIFEST, hasFrontendConfig, isFrontendConfig, loadFrontendDiagnostics,
} from './frontend-diagnostics-adapter.js';
import { devopsManifest, doctorGitSafety, doctorPortRadar, GIT_SAFETY_ID, PORT_RADAR_ID, loadGitSafety } from './devops-adapter.js';
import { LocalPluginStorage } from './storage.js';
import { LANHU_MANIFEST, loadLanhuAdapter, loadPluginModule } from './adapters.js';
import { LANHU_PLUGIN_ID, LanhuDeferredError, lanhuCooldown, migrateSnapshots, resetLanhuQueues } from '../tools/lanhu-policy.js';
import { hasLanhuSession } from '../tools/document-session.js';
import { listConfiguredSources } from '../tools/sources-registry.js';

const SENTRY_ID = 'sentry-observability';
// Source plugins live at the repository root. Installed plugins are siblings of toolchain.
const toolchainParent = new URL('../../../', import.meta.url);
const sentryManifest = new URL(
  path.basename(fileURLToPath(toolchainParent)) === 'modules'
    ? '../plugins/sentry-observability/plugin.json' : 'plugins/sentry-observability/plugin.json',
  toolchainParent,
);
const loadSentry = () => loadPluginModule<{
  doctor(ctx: PluginRuntimeContext): Promise<PluginDoctorCheck[]>;
  execute(ctx: PluginRuntimeContext, action: string, input: Record<string,string>): Promise<{ issues?: {id:string; project:string; title:string}[]; packet?: object; markdown?: string }>;
}>(new URL('./runtime.mjs', sentryManifest));

const DBHUB_ID = 'dbhub';
const DBHUB_MANIFEST = new URL('../../../plugins/dbhub/plugin.json', import.meta.url);
const DBHUB_BRIDGE = new URL('./src/bridge.mjs', DBHUB_MANIFEST);
const DBHUB_CONFIG = new URL('./src/config.mjs', DBHUB_MANIFEST);
const DBHUB_RECOMMEND = new URL('./src/recommend.mjs', DBHUB_MANIFEST);
const databaseObjectTypes = new Set(['schema', 'table', 'view', 'column', 'procedure', 'function', 'index']);

export { FEISHU_PLUGIN_ID } from './feishu-adapter.js';
const CONTEXT7_MANIFEST = new URL('../../../plugins/context7/plugin.json', import.meta.url);
const feishuAdapter: PluginRuntimeAdapter = { doctor: doctorFeishu };

function readManifest(file: string): unknown {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.size > 128 * 1024) {
    throw new PluginError('INVALID_PLUGIN_MANIFEST', 'Plugin manifest must be a regular JSON file up to 128 KiB.');
  }
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function projectStacks(root: string, detectDbhubStacks?: typeof import('../../../plugins/dbhub/src/recommend.mjs')['detectDbhubStacks']): Set<string> {
  const stacks = new Set<string>();
  const pending = [{ dir: root, depth: 0 }];
  for (let entry = pending.pop(); entry; entry = pending.pop()) {
    const children = fs.readdirSync(entry.dir, { withFileTypes: true });
    const files = new Set(children.filter((child) => child.isFile()).map((child) => child.name));
    if ([...files].some(isFrontendConfig)) stacks.add(FRONTEND_DIAGNOSTICS_ID);
    if (files.has('Cargo.toml')) stacks.add('rust');
    if (files.has('pubspec.yaml')) stacks.add('dart');
    if (files.has('pubspec.yaml') && /^\s+sdk:\s+flutter\s*$/m.test(fs.readFileSync(path.join(entry.dir, 'pubspec.yaml'), 'utf8'))) {
      stacks.add('flutter');
    }
    let dependencies: Record<string, unknown> | undefined;
    if (files.has('package.json')) {
      stacks.add('node');
      try {
        const pkg = JSON.parse(fs.readFileSync(path.join(entry.dir, 'package.json'), 'utf8'));
        const deps = { ...pkg.dependencies, ...pkg.devDependencies, ...pkg.peerDependencies };
        dependencies = deps;
        if (deps.vue || deps.nuxt) stacks.add('vue');
        if (deps.electron || deps['electron-vite']) stacks.add('electron');
        if (deps.react) stacks.add('react');
        if (deps.vite) stacks.add('vite');
        if (deps.playwright || deps['playwright-core'] || deps['@playwright/test'] || deps['@playwright/cli']) stacks.add('playwright');
        if (deps.pg || deps.postgres) stacks.add('postgres');
        if (deps['@tauri-apps/api']) stacks.add('tauri');
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
      }
    }
    detectDbhubStacks?.(stacks, entry.dir, files, dependencies);
    if (entry.depth >= 3) continue;
    for (const child of children) {
      if (!child.isDirectory() || child.name.startsWith('.') ||
        ['node_modules', 'target', 'dist', 'build', 'vendor', 'coverage'].includes(child.name)) continue;
      pending.push({ dir: path.join(entry.dir, child.name), depth: entry.depth + 1 });
    }
  }
  return stacks;
}

function badRequest(): never {
  throw new PluginError('INVALID_PLUGIN_REQUEST', 'Invalid plugin command or arguments.');
}

export function pluginFailure(error: unknown): Extract<PluginCommandResult<PluginCommandName>, { ok: false }> {
  if (error instanceof PluginError) {
    return { ok: false, ...error.failure(), ...(error instanceof PluginDoctorError && { doctor: error.doctor }) };
  }
  return { ok: false, code: 'PLUGIN_RUNTIME_UNAVAILABLE', message: 'Plugin runtime is unavailable.', incomplete: true };
}

function marketStorage(workspace: ShadowWorkspace, configRoot: string): LocalPluginStorage {
  return new LocalPluginStorage(
    workspace.paths.projectRoot,
    path.join(workspace.paths.rootDir, 'plugins'),
    path.join(configRoot, 'plugin-settings', workspace.paths.projectHash),
    new Map([[DBHUB_ID, path.join(configRoot, 'secrets', workspace.paths.projectHash)]]),

  );
}

export function openFeishuWorkspaceConfig(workspace: ShadowWorkspace) {
  const storage = marketStorage(workspace, path.join(os.homedir(), '.config', 'quiteer-loom'));
  return { config: storage.read(FEISHU_PLUGIN_ID, true).values, cachePath: storage.ensureCache(FEISHU_PLUGIN_ID) };
}

export class PluginMarket {
  readonly runtime: PluginRuntimeManager;
  private readonly storage: LocalPluginStorage;
  private readonly invalid = new Map<string, string>();
  private reject(id: string, error: unknown) {
    const reason = error instanceof Error ? error.message : 'Invalid manifest';
    this.invalid.set(id, reason);
    console.error('Rejected plugin %s: %s', id, reason);
  }
  private readonly cli = new Map<string, { entry: string; commands: string[] }>();
  private readonly servers = new Map<string, { command: string; args: string[] }>();
  private readonly descriptorsOnly = new Set<string>();

  constructor(private readonly workspace: ShadowWorkspace, private readonly configRoot = path.join(os.homedir(), '.config', 'quiteer-loom'),
    frontend?: { forceDefault?: boolean; doctor: () => PluginDoctorCheck[] }) {
    this.storage = marketStorage(workspace, configRoot);
    this.runtime = new PluginRuntimeManager(this.storage);

    try {
      migrateFeishuCache(workspace.paths.rootDir);
      const legacy = readManifest(fileURLToPath(FEISHU_MANIFEST)) as Record<string, unknown>;
      const { id, name, version, description } = legacy;
      const manifest = parseLoomPluginManifest({
        ...legacy.market as object, id, name, version, description,
      });
      if (manifest.id !== FEISHU_PLUGIN_ID) throw new Error('Built-in plugin ID mismatch.');
      this.runtime.register(manifest, feishuAdapter, true);
    } catch (error) {
      this.reject(FEISHU_PLUGIN_ID, error);
    }

    try {
      const manifest = parseLoomPluginManifest(readManifest(fileURLToPath(CONTEXT7_MANIFEST)));
      if (manifest.id !== 'context7') throw new Error('Built-in plugin ID mismatch.');
      const entry = fileURLToPath(new URL('./src/cli.mjs', CONTEXT7_MANIFEST));
      this.runtime.register(manifest, {
        doctor: async ctx => JSON.parse(await runPluginProcess(entry, ['doctor-checks'], ctx, {
          env: { CONTEXT7_API_KEY: String(ctx.config.CONTEXT7_API_KEY || process.env.CONTEXT7_API_KEY || '') },
        })),
      });
      if (manifest.mcpServer) this.servers.set(manifest.id, {
        command: process.execPath, args: [entry, ...manifest.mcpServer.args, '--project', workspace.paths.projectRoot],
      });
    } catch (error) {
      this.reject('context7', error);
    }

    try {
      const manifest = parseLoomPluginManifest(readManifest(fileURLToPath(DBHUB_MANIFEST)));
      if (manifest.id !== DBHUB_ID || !manifest.configSchema?.some(field => field.key === 'dsn' && field.secret)) {
        throw new Error('Invalid DBHub secret configuration.');
      }
      this.runtime.register(manifest, {
        doctor: async ctx => (await loadPluginModule<typeof import('../../../plugins/dbhub/src/bridge.mjs')>(DBHUB_BRIDGE)).doctor(ctx),
      });
    } catch (error) {
      this.reject(DBHUB_ID, error);
    }

    try {
      const manifest = parseLoomPluginManifest(readManifest(fileURLToPath(sentryManifest)));
      if (manifest.id !== SENTRY_ID || !manifest.configSchema?.some(field => field.key === 'authToken' && field.secret))
        throw new Error('Invalid Sentry manifest');
      this.runtime.register(manifest, { doctor: async ctx => (await loadSentry()).doctor(ctx) });
    } catch (error) { this.reject(SENTRY_ID, error); }

    const flutterManifest = new URL('../../../plugins/flutter-dart/plugin.json', import.meta.url);
    try {
      const manifest = parseLoomPluginManifest(readManifest(fileURLToPath(flutterManifest)));
      if (manifest.id !== 'flutter-dart') throw new Error('Built-in plugin ID mismatch.');
      const entry = fileURLToPath(new URL('./src/cli.mjs', flutterManifest));
      this.runtime.register(manifest, {
        doctor: async ctx => JSON.parse(await runPluginProcess(entry, ['market-doctor'], ctx, {
          input: JSON.stringify({ projectRoot: workspace.paths.projectRoot, config: ctx.config }),
        })),
      });
      if (manifest.mcpServer) this.servers.set(manifest.id, manifest.mcpServer);
    } catch (error) {
      this.reject('flutter-dart', error);
    }

    try {
      const manifest = parseLoomPluginManifest(readManifest(fileURLToPath(LANHU_MANIFEST)));
      if (manifest.id !== LANHU_PLUGIN_ID) throw new Error('Built-in plugin ID mismatch.');
      this.runtime.register(manifest, {
        doctor: async ctx => (await loadLanhuAdapter()).doctor(ctx,
          listConfiguredSources(workspace).filter(source => source.kind === 'lanhu').map(source => source.url),
          address => hasLanhuSession(workspace, address), lanhuCooldown),
      }, true);
    } catch (error) {
      this.reject(LANHU_PLUGIN_ID, error);
    }

    try {
      const file = new URL('../../../plugins/graphify/plugin.json', import.meta.url);
      const manifest = parseLoomPluginManifest(readManifest(fileURLToPath(file)));
      if (manifest.id !== 'graphify') throw new Error('Built-in plugin ID mismatch.');
      this.runtime.register(manifest, {
        doctor: async ctx => JSON.parse(await runPluginProcess(fileURLToPath(new URL('./src/cli.mjs', file)),
          ['doctor', '--checks', '--project', workspace.paths.projectRoot], ctx)),
      });
    } catch (error) {
      this.reject('graphify', error);
    }

    const verifyManifest = new URL('../../../plugins/web-electron-verify/plugin.json', import.meta.url);
    try {
      const manifest = parseLoomPluginManifest(readManifest(fileURLToPath(verifyManifest)));
      if (manifest.id !== 'web-electron-verify') throw new Error('Built-in plugin ID mismatch.');
      const entry = new URL('./src/doctor.mjs', verifyManifest);
      this.runtime.register(manifest, {
        doctor: async ctx => {
          const { doctor } = await loadPluginModule<{
            doctor(config: PluginRuntimeContext['config'], options: { cwd: string; signal: AbortSignal }): Promise<PluginDoctorCheck[]>;
          }>(entry);
          return doctor(ctx.config, { cwd: ctx.cachePath, signal: ctx.signal });
        },
      });
    } catch (error) {
      this.reject('web-electron-verify', error);
    }

    try {
      const manifest = parseLoomPluginManifest(readManifest(fileURLToPath(AI_HARNESS_MANIFEST)));
      if (manifest.id !== AI_HARNESS_ID) throw new Error('Built-in plugin ID mismatch.');
      this.runtime.register(manifest, {
        doctor: async () => (await loadAiHarness()).doctor(workspace.paths.projectRoot, this.storage.read(AI_HARNESS_ID, true).enabled),
      }, true);
    } catch (error) {
      this.reject(AI_HARNESS_ID, error);
    }

    try {
      const manifest = parseLoomPluginManifest(readManifest(fileURLToPath(FRONTEND_DIAGNOSTICS_MANIFEST)));
      if (manifest.id !== FRONTEND_DIAGNOSTICS_ID) throw new Error('Built-in plugin ID mismatch.');
      this.runtime.register(manifest, {
        doctor: async () => {
          await loadFrontendDiagnostics();
          return frontend?.doctor() ?? [{ key: 'runtime', label: 'Frontend diagnostics', status: 'warn', detail: 'No diagnostic session is running.' }];
        },
      }, frontend?.forceDefault || hasFrontendConfig(workspace.paths.projectRoot));
    } catch (error) {
      this.reject(FRONTEND_DIAGNOSTICS_ID, error);
    }

    const devopsPlugins = [
      { id: GIT_SAFETY_ID, doctor: (ctx: PluginRuntimeContext) => doctorGitSafety(workspace.paths.projectRoot, ctx.signal) },
      { id: PORT_RADAR_ID, doctor: (ctx: PluginRuntimeContext) => doctorPortRadar(ctx.signal) },
    ];
    for (const { id, doctor } of devopsPlugins) {
      try {
        const manifest = parseLoomPluginManifest(readManifest(fileURLToPath(devopsManifest(id))));
        if (manifest.id !== id) throw new Error('Built-in plugin ID mismatch.');
        this.runtime.register(manifest, { doctor }, true);
      } catch (error) {
        this.reject(id, error);
      }
    }

    for (const { manifest } of this.runtime.list(new Set())) {
      if (['graphify', 'context7', 'flutter-dart', 'web-electron-verify'].includes(manifest.id)) {
        this.cli.set(manifest.id, {
          entry: fileURLToPath(new URL('../../../plugins/' + manifest.id + '/src/cli.mjs', import.meta.url)),
          commands: (manifest.capabilities ?? []).flatMap(cap => typeof cap !== 'string' && cap.kind === 'cli'
            ? [cap.name.slice(manifest.id.length + 1)] : []),
        });
      }
    }

    const catalog = path.join(configRoot, 'plugins');
    if (!fs.lstatSync(catalog, { throwIfNoEntry: false })?.isDirectory()) return;
    for (const folder of fs.readdirSync(catalog, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const id = folder.name;
      if (!folder.isDirectory()) continue;
      if (!isPluginId(id)) { this.reject(id, new Error('Invalid plugin directory ID.')); continue; }
      const file = path.join(catalog, id, 'plugin.json');
      if (!fs.existsSync(file)) continue;
      if (this.runtime.has(id) || this.invalid.has(id)) {
        console.error('Rejected plugin %s: bundled ID already registered.', id);
        continue;
      }
      try {
        const raw = readManifest(file);
        // Legacy source manifests keep their existing discovery path.
        if (!raw || typeof raw !== 'object' || !Object.hasOwn(raw, 'manifestVersion')) continue;
        const manifest = parseLoomPluginManifest(raw);
        if (manifest.id !== id) throw new Error('Plugin ID and folder name differ.');
        // User-installed descriptors may contribute a Node stdio module. Never execute
        // a descriptor-supplied shell, runtime flag, or binary from PATH.
        if (manifest.mcpServer) {
          const { command, args } = manifest.mcpServer;
          const bundle = fs.realpathSync(path.dirname(file));
          const entry = args[0] && fs.realpathSync(path.resolve(bundle, args[0]));
          if (command !== 'node' || !entry || !entry.startsWith(bundle + path.sep) ||
            !/\.(?:mjs|cjs|js)$/.test(entry) || !fs.statSync(entry).isFile() ||
            !process.allowedNodeEnvironmentFlags.has('--permission')) {
            throw new Error('External MCP requires a bundled Node entry and filesystem permissions support.');
          }
          const cache = this.storage.cachePath(id);
          this.servers.set(id, { command: process.execPath, args: [
            '--permission', '--allow-fs-read=' + bundle, '--allow-fs-read=' + cache,
            '--allow-fs-write=' + cache, '--', entry, ...args.slice(1),
          ] });
        }
        this.runtime.register(manifest, {
          doctor: async () => [{
            key: 'adapter', label: 'Runtime adapter', status: manifest.skills?.length || manifest.mcpServer ? 'pass' : 'fail',
            detail: manifest.skills?.length || manifest.mcpServer ? 'Declarative harness contributions.' : 'Runtime adapter unavailable.',
          }],
        });
        if (!manifest.skills?.length && !manifest.mcpServer) this.descriptorsOnly.add(id);
      } catch (error) {
        this.servers.delete(id);
        this.reject(id, error);
      }
    }
  }

  private async setEnabled(id: string, enabled: boolean, switchConflicts = false):
    Promise<PluginCommandResult<'plugin_enable' | 'plugin_disable'>> {
    let result;
    try {
      result = this.runtime.enable(id, enabled, switchConflicts);
    } catch (error) {
      let current: boolean | null = null;
      try { current = this.runtime.enabled(id); } catch { /* Unknown when settings are unreadable. */ }
      return { ...pluginFailure(error), toggle: { workspaceUpdated: false, enabled: current, harnessSync: 'not_started' } };
    }
    const applied = { workspaceUpdated: true, enabled };
    try {
      const harnessSync = await this.syncHarness();
      return { ok: true, result, toggle: { ...applied, harnessSync } };
    } catch (error) {
      const failure = pluginFailure(error);
      return { ...failure, toggle: { ...applied, harnessSync: 'failed' },
        message: `工作区已${enabled ? '启用' : '停用'}插件 ${id}，Harness 同步失败：${failure.message}` };
    }
  }

  private async syncHarness(): Promise<'completed' | 'not_required'> {
    if (this.runtime.has(AI_HARNESS_ID) && this.configRoot === path.join(os.homedir(), '.config', 'quiteer-loom') &&
        fs.existsSync(path.join(this.configRoot, 'harness', 'managed-files.json'))) {
      const output = await runPluginProcess(fileURLToPath(new URL('../../dist/cli/daemon-cli.js', import.meta.url)),
        ['harness', 'reconcile', '--project', this.workspace.paths.projectRoot], {
          config: {}, cachePath: this.storage.ensureCache(AI_HARNESS_ID),
          signal: AbortSignal.timeout(15_000),
        });
      const report = JSON.parse(output);
      if (report.errors.length) throw new PluginError('PLUGIN_CONFIG_INVALID', report.errors.join('\n'));
      return 'completed';
    }
    return 'not_required';
  }

  gitSafetyEnabled(): boolean {
    return this.runtime.has(GIT_SAFETY_ID) && this.storage.read(GIT_SAFETY_ID, true).enabled;
  }

  private async gitSafety() {
    if (!this.runtime.has(GIT_SAFETY_ID)) throw new PluginError('PLUGIN_RUNTIME_UNAVAILABLE', 'Git 安全插件未安装。');
    if (!this.gitSafetyEnabled()) throw new PluginError('PLUGIN_DISABLED', '此工作区已停用 Git 安全插件。');
    const adapter = await loadGitSafety();
    if (!this.gitSafetyEnabled()) throw new PluginError('PLUGIN_DISABLED', '此工作区已停用 Git 安全插件。');
    return adapter;
  }

  async runGitSafety<T>(
    action: string, caller: string,
    task: (adapter: Awaited<ReturnType<typeof loadGitSafety>>, ctx: PluginRuntimeContext) => T | Promise<T>,
  ): Promise<T> {
    if (!this.runtime.has(GIT_SAFETY_ID)) throw new PluginError('PLUGIN_RUNTIME_UNAVAILABLE', 'Git 安全插件未安装。');
    if (!this.gitSafetyEnabled()) throw new PluginError('PLUGIN_DISABLED', '此工作区已停用 Git 安全插件。');
    return this.runtime.execute(GIT_SAFETY_ID, action, caller, async ctx => {
      const adapter = await this.gitSafety();
      ctx.signal.throwIfAborted();
      return task(adapter, ctx);
    });
  }

  frontendSettings() {
    if (!this.runtime.has(FRONTEND_DIAGNOSTICS_ID)) return;
    const { status } = this.runtime.state(FRONTEND_DIAGNOSTICS_ID, 0);
    if (status === 'disabled' || status === 'circuit_open') return;
    return {
      config: this.runtime.configGet(FRONTEND_DIAGNOSTICS_ID).values,
    };
  }

  prepareLanhuCache(): void {
    if (!this.runtime.has(LANHU_PLUGIN_ID) && fs.existsSync(LANHU_MANIFEST)) {
      throw new PluginError('PLUGIN_RUNTIME_UNAVAILABLE', '蓝湖插件适配器不可用。');
    }
    this.storage.ensureCache(LANHU_PLUGIN_ID);
    try {
      migrateSnapshots(this.workspace.paths.rootDir);
    } catch (error) {
      throw new PluginError('PLUGIN_STORAGE_ERROR', error instanceof Error ? error.message : '蓝湖缓存迁移失败。');
    }
  }

  async runLanhu<T>(action: string, caller: string, task: (ctx: PluginRuntimeContext) => Promise<T>): Promise<T> {
    // The standalone toolchain keeps its existing prototype reader when no plugin bundle is present.
    if (!this.runtime.has(LANHU_PLUGIN_ID) && !fs.existsSync(LANHU_MANIFEST)) {
      return task({
        cachePath: this.storage.ensureCache(LANHU_PLUGIN_ID),
        config: {},
        signal: AbortSignal.timeout(30_000),
      });
    }
    let original: unknown;
    try {
      return await this.runtime.execute(LANHU_PLUGIN_ID, action, caller, async ctx => {
        try { return await task(ctx); }
        catch (error) { original = error; throw error; }
      }, { countFailure: error => !(error instanceof LanhuDeferredError) });
    } catch (error) {
      // Preserve the existing source CLI diagnostics. Runtime telemetry uses generic failures.
      if (error instanceof PluginError && error.code === 'PLUGIN_CALL_FAILED' && original instanceof Error) {
        throw new PluginError(error.code, original.message);
      }
      throw error;
    }
  }

  async command(raw: unknown): Promise<PluginCommandResult<PluginCommandName>> {
    try {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) badRequest();
      const { command, id, key, value, textValue, tail, objectType, pattern, caller } = raw as Record<string, unknown>;
      const recommend = command === 'plugin_list' && this.runtime.has(DBHUB_ID) && fs.existsSync(DBHUB_RECOMMEND)
        ? (await loadPluginModule<typeof import('../../../plugins/dbhub/src/recommend.mjs')>(DBHUB_RECOMMEND)).detectDbhubStacks
        : undefined;
      const stacksFor = (root: string) => projectStacks(root, recommend);
      if (command === 'plugin_list') {
        const list = this.runtime.list(stacksFor(this.workspace.paths.projectRoot));
        const graph = list.find(item => item.manifest.id === 'graphify');
        if (graph) {
          const stacks: Set<string> | undefined = await import(new URL('../../../plugins/graphify/src/market.mjs', import.meta.url).href)
            .then(module => module.graphifyStacks(this.workspace.paths.projectRoot)).catch(() => undefined);
          graph.matchedStacks = graph.manifest.recommendedForStacks.filter(stack => graph.matchedStacks.includes(stack) || stacks?.has(stack));
          graph.recommended = graph.matchedStacks.length > 0;
        }
        return { ok: true, result: list };
      }
      if (command === 'plugin_status') {
        if (this.runtime.has(LANHU_PLUGIN_ID) && fs.existsSync(path.join(this.workspace.paths.rootDir, 'lanhu-snapshots'))) {
          this.prepareLanhuCache();
        }
        return { ok: true, result: await this.runtime.statusAsync() };
      }
      if (!isPluginId(id)) badRequest();
      if (this.invalid.has(id)) throw new PluginError('INVALID_PLUGIN_MANIFEST', this.invalid.get(id)!);
      if (id === LANHU_PLUGIN_ID && (command === 'plugin_doctor' || command === 'plugin_cache_clear')) {
        this.prepareLanhuCache();
      }
      switch (command) {
        case 'plugin_cli': {
          const adapter = this.cli.get(id);
          const args = (raw as Record<string, unknown>).args;
          if (!adapter || !Array.isArray(args) || !args.every((arg): arg is string => typeof arg === 'string' &&
            !/^--project(?:=|$)/.test(arg)) || !adapter.commands.some(cmd =>
              cmd.split(' ').every((part, index) => args[index] === part))) badRequest();
          const result = await this.runtime.execute(id, args[0], 'cli', ctx => runPluginProcess(adapter.entry,
            [...args, '--project', this.workspace.paths.projectRoot], ctx, {
              env: { SHADOW_TOOLCHAIN_CACHE_DIR: path.dirname(this.workspace.paths.rootDir) },
            }));
          return { ok: true, result: JSON.parse(result) };
        }
        case 'plugin_mcp': {
          const server = this.servers.get(id);
          if (!server) badRequest();
          const request = (raw as Record<string, unknown>).request;
          const { invokePluginMcp } = await import('./mcp-bridge.js');
          return { ok: true, result: await this.runtime.execute(id, 'mcp', 'mcp',
            ctx => invokePluginMcp(id, server, request, ctx)) };
        }
        case 'plugin_sentry': {
          const { action, input = {} } = raw as Record<string, unknown>;
          if (id !== SENTRY_ID || typeof action !== 'string' ||
            !['sentry_list_issues','sentry_get_crash_packet','sentry_release_regressions','recent'].includes(action) ||
            !input || typeof input !== 'object' || Array.isArray(input) ||
            Object.values(input).some(v => typeof v !== 'string')) badRequest();
          const result = await this.runtime.execute(id, action, caller === 'mcp' || caller === 'desktop' ? caller : 'cli',
            async ctx => (await loadSentry()).execute(ctx, action, input as Record<string,string>));
          return { ok: true, result };
        }
        case 'plugin_schema': {
          if (id !== DBHUB_ID || (objectType !== undefined && (typeof objectType !== 'string' || !databaseObjectTypes.has(objectType)))
            || (pattern !== undefined && (typeof pattern !== 'string' || pattern.length > 128))) badRequest();
          const { probeSchema } = await loadPluginModule<typeof import('../../../plugins/dbhub/src/bridge.mjs')>(DBHUB_BRIDGE);
          const result = await this.runtime.execute(id, 'dbhub_schema', caller === 'mcp' ? 'mcp' : 'cli',
            ctx => probeSchema(ctx, { objectType, pattern }));
          return { ok: true, result };
        }
        case 'plugin_doctor': return { ok: true, result: await this.runtime.doctor(id) };
        case 'plugin_enable':
          if ('switchConflicts' in raw && typeof raw.switchConflicts !== 'boolean') badRequest();
          if (this.descriptorsOnly.has(id)) throw new PluginError('PLUGIN_RUNTIME_UNAVAILABLE', 'Plugin runtime adapter is unavailable.');
          return this.setEnabled(id, true, (raw as Record<string, unknown>).switchConflicts === true);
        case 'plugin_disable': return this.setEnabled(id, false);
        case 'plugin_config_get': return { ok: true, result: this.runtime.configGet(id) };
        case 'plugin_config_set': {
          if (typeof key !== 'string') badRequest();
          if (id === DBHUB_ID) {
            const { parseDsn, validDbType, validTimeout } =
              await loadPluginModule<typeof import('../../../plugins/dbhub/src/config.mjs')>(DBHUB_CONFIG);
            if ((key === 'dsn' && !parseDsn(value)) ||
              (key === 'dbType' && !validDbType(value)) ||
              (key === 'queryTimeoutMs' && !validTimeout(textValue === true && typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value))) {
              throw new PluginError('PLUGIN_CONFIG_INVALID', 'Invalid DBHub configuration value.');
            }
          }
          return { ok: true, result: this.runtime.configSet(id, key, value, textValue === true) };
        }
        case 'plugin_cache_clear': {
          const result = this.runtime.clearCache(id);
          if (id === LANHU_PLUGIN_ID) resetLanhuQueues(this.workspace.paths.rootDir);
          return { ok: true, result };
        }
        case 'plugin_logs':
          if (tail !== undefined && typeof tail !== 'number') badRequest();
          return { ok: true, result: this.runtime.logs(id, tail) };
        case 'plugin_restart': return { ok: true, result: await this.runtime.restart(id) };
        case 'plugin_recover': return { ok: true, result: await this.runtime.recover(id) };
        default: badRequest();
      }
    } catch (error) {
      return pluginFailure(error);
    }
  }

  async feishuTable(raw: unknown): Promise<{ ok: true; result: string } | ReturnType<typeof pluginFailure>> {
    try {
      if (!raw || typeof raw !== 'object') badRequest();
      const { action, args, stdin, caller } = raw as Record<string, unknown>;
      if (typeof action !== 'string' || !['list', 'create', 'update', 'delete', 'pull', 'report-back'].includes(action) ||
        !Array.isArray(args) || !args.every((arg): arg is string => typeof arg === 'string') ||
        args.includes('--project') || (stdin !== undefined && typeof stdin !== 'string')) badRequest();
      const origin = caller === 'desktop' ? 'desktop' : 'cli';
      const result = await this.runtime.execute(FEISHU_PLUGIN_ID, 'feishu_' + action, origin, ctx =>
        runFeishuCommand([action, ...args], ctx, {
          input: stdin, caller: origin, projectRoot: this.workspace.paths.projectRoot, cacheBaseDir: path.dirname(this.workspace.paths.rootDir),
        }));
      return { ok: true, result };
    } catch (error) {
      const failure = pluginFailure(error);
      if (failure.code === 'PLUGIN_TIMEOUT') failure.message = '飞书操作超时，请核对原表后重试。';
      return failure;
    }
  }
}

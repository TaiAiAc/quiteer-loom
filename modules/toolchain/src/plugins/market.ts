import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  isPluginId, parseLoomPluginManifest, PluginDoctorError, PluginError, PluginRuntimeManager,
} from '@shadow/protocol';
import type { PluginCommandName, PluginCommandResult } from '@shadow/protocol';
import type { ShadowWorkspace } from '../workspace/shadow-workspace.js';
import { runPluginProcess } from './process.js';
import { LocalPluginStorage } from './storage.js';

export const FEISHU_PLUGIN_ID = 'quiteer-plugin-feishu-tables';
const FEISHU_MANIFEST = new URL('../../../plugins/feishu-tables/plugin.json', import.meta.url);
export const feishuEntry = fileURLToPath(new URL('./src/cli.mjs', FEISHU_MANIFEST));
const CONTEXT7_MANIFEST = new URL('../../../plugins/context7/plugin.json', import.meta.url);

function readManifest(file: string): unknown {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.size > 128 * 1024) {
    throw new PluginError('INVALID_PLUGIN_MANIFEST', 'Plugin manifest must be a regular JSON file up to 128 KiB.');
  }
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function projectStacks(root: string): Set<string> {
  const stacks = new Set<string>();
  const pending = [{ dir: root, depth: 0 }];
  for (let entry = pending.pop(); entry; entry = pending.pop()) {
    const children = fs.readdirSync(entry.dir, { withFileTypes: true });
    const files = new Set(children.filter((child) => child.isFile()).map((child) => child.name));
    if (files.has('Cargo.toml')) stacks.add('rust');
    if (files.has('pubspec.yaml')) stacks.add('dart');
    if (files.has('pubspec.yaml') && /^\s+sdk:\s+flutter\s*$/m.test(fs.readFileSync(path.join(entry.dir, 'pubspec.yaml'), 'utf8'))) {
      stacks.add('flutter');
    }
    if (files.has('package.json')) {
      stacks.add('node');
      try {
        const pkg = JSON.parse(fs.readFileSync(path.join(entry.dir, 'package.json'), 'utf8'));
        const deps = { ...pkg.dependencies, ...pkg.devDependencies, ...pkg.peerDependencies };
        if (deps.vue || deps.nuxt) stacks.add('vue');
        if (deps.electron || deps['electron-vite']) stacks.add('electron');
        if (deps.pg || deps.postgres) stacks.add('postgres');
        if (deps['@tauri-apps/api']) stacks.add('tauri');
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
      }
    }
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

export class PluginMarket {
  readonly runtime: PluginRuntimeManager;
  private readonly invalid = new Set<string>();
  private readonly descriptorsOnly = new Set<string>();

  constructor(private readonly workspace: ShadowWorkspace, configRoot = path.join(os.homedir(), '.config', 'quiteer-loom')) {
    this.runtime = new PluginRuntimeManager(new LocalPluginStorage(
      workspace.paths.projectRoot,
      path.join(workspace.paths.rootDir, 'plugins'),
      path.join(configRoot, 'plugin-settings', workspace.paths.projectHash),
    ), { timeoutMs: 300_000 });

    try {
      const legacy = readManifest(fileURLToPath(FEISHU_MANIFEST)) as Record<string, unknown>;
      const { id, name, version, description } = legacy;
      const manifest = parseLoomPluginManifest({
        ...legacy.market as object, id, name, version, description,
      });
      if (manifest.id !== FEISHU_PLUGIN_ID) throw new Error('Built-in plugin ID mismatch.');
      this.runtime.register(manifest, {
        doctor: async ctx => JSON.parse(await runPluginProcess(feishuEntry, ['doctor'], ctx, {
          expectedFailurePrefix: '[feishu-tables]',
        })),
      }, true);
    } catch {
      this.invalid.add(FEISHU_PLUGIN_ID);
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
    } catch {
      this.invalid.add('context7');
    }

    const catalog = path.join(configRoot, 'plugins');
    if (!fs.lstatSync(catalog, { throwIfNoEntry: false })?.isDirectory()) return;
    for (const folder of fs.readdirSync(catalog, { withFileTypes: true })) {
      const id = folder.name;
      if (!folder.isDirectory() || !isPluginId(id) || id === FEISHU_PLUGIN_ID || id === 'context7') continue;
      const file = path.join(catalog, id, 'plugin.json');
      if (!fs.existsSync(file)) continue;
      try {
        const raw = readManifest(file);
        // Legacy source manifests keep their existing discovery path.
        if (!raw || typeof raw !== 'object' || !Object.hasOwn(raw, 'manifestVersion')) continue;
        const manifest = parseLoomPluginManifest(raw);
        if (manifest.id !== id) throw new Error('Plugin ID and folder name differ.');
        this.runtime.register(manifest, {
          doctor: async () => [{
            key: 'adapter', label: 'Runtime adapter', status: 'fail',
            detail: 'This Loom build does not include an adapter for this descriptor.',
          }],
        });
        this.descriptorsOnly.add(id);
      } catch {
        this.invalid.add(id);
      }
    }
  }

  async command(raw: unknown): Promise<PluginCommandResult<PluginCommandName>> {
    try {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) badRequest();
      const { command, id, key, value, textValue, tail } = raw as Record<string, unknown>;
      const listed = await import(new URL('../../../plugins/graphify/src/market.mjs', import.meta.url).href).then(module => module.connectGraphify(this.runtime, this.workspace.paths.projectRoot, command, id, projectStacks, runPluginProcess)).catch(() => undefined); if (command === 'plugin_list') return { ok: true, result: listed ?? this.runtime.list(projectStacks(this.workspace.paths.projectRoot)) };
      if (command === 'plugin_status') return { ok: true, result: this.runtime.status() };
      if (!isPluginId(id)) badRequest();
      if (this.invalid.has(id)) throw new PluginError('INVALID_PLUGIN_MANIFEST', 'Plugin manifest could not be loaded.');
      switch (command) {
        case 'plugin_doctor': return { ok: true, result: await this.runtime.doctor(id) };
        case 'plugin_enable':
          if (this.descriptorsOnly.has(id)) throw new PluginError('PLUGIN_RUNTIME_UNAVAILABLE', 'Plugin runtime adapter is unavailable.');
          return { ok: true, result: this.runtime.enable(id, true) };
        case 'plugin_disable': return { ok: true, result: this.runtime.enable(id, false) };
        case 'plugin_config_get': return { ok: true, result: this.runtime.configGet(id) };
        case 'plugin_config_set':
          if (typeof key !== 'string') badRequest();
          return { ok: true, result: this.runtime.configSet(id, key, value, textValue === true) };
        case 'plugin_cache_clear': return { ok: true, result: this.runtime.clearCache(id) };
        case 'plugin_logs':
          if (tail !== undefined && typeof tail !== 'number') badRequest();
          return { ok: true, result: this.runtime.logs(id, tail) };
        case 'plugin_restart': return { ok: true, result: await this.runtime.restart(id) };
        case 'plugin_recover': return { ok: true, result: this.runtime.recover(id) };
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
      const result = await this.runtime.execute(FEISHU_PLUGIN_ID, 'feishu_' + action,
        caller === 'desktop' ? 'desktop' : 'cli', ctx => runPluginProcess(
          feishuEntry, [action, ...args, '--project', this.workspace.paths.projectRoot], ctx,
          {
            input: stdin,
            env: {
              SHADOW_TOOLCHAIN_CACHE_DIR: path.dirname(this.workspace.paths.rootDir),
              QUITEER_HISTORY_CALLER: caller === 'desktop' ? 'desktop' : 'cli',
            },
            expectedFailurePrefix: '[feishu-tables]',
          },
        ));
      return { ok: true, result };
    } catch (error) {
      const failure = pluginFailure(error);
      if (failure.code === 'PLUGIN_TIMEOUT') failure.message = '飞书操作超时，请核对原表后重试。';
      return failure;
    }
  }
}

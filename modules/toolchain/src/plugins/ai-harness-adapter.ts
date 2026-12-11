import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PluginError } from '@shadow/protocol';
import { atomicJson } from '../../runtime/operation-history.mjs';
import { externalMcpServers } from '../cli/external-mcp.js';
import { computeProjectHash, ShadowWorkspace } from '../workspace/shadow-workspace.js';
import { loadPluginModule } from './adapters.js';
import { LocalPluginStorage } from './storage.js';

export const AI_HARNESS_ID = 'ai-harness';
export const AI_HARNESS_MANIFEST = new URL('../../../plugins/ai-harness/plugin.json', import.meta.url);
const entry = new URL('./dist/index.js', AI_HARNESS_MANIFEST);

export function loadAiHarness() {
  return loadPluginModule<typeof import('../../../plugins/ai-harness/dist/index.js')>(entry);
}

function settingsDirectory(project: string) {
  return path.join(os.homedir(), '.config', 'quiteer-loom', 'plugin-settings', computeProjectHash(project));
}

export function harnessPluginSettingsFile(project: string) {
  return path.join(settingsDirectory(project), AI_HARNESS_ID + '.json');
}

export function harnessPluginSettings(project: string, cacheDir?: string) {
  const workspace = new ShadowWorkspace(project, cacheDir);
  const storage = new LocalPluginStorage(workspace.paths.projectRoot, path.join(workspace.paths.rootDir, 'plugins'), settingsDirectory(project));
  return storage.read(AI_HARNESS_ID, true);
}

export function requireHarnessPlugin(project: string, cacheDir?: string) {
  const settings = harnessPluginSettings(project, cacheDir);
  if (!settings.enabled) throw new PluginError('PLUGIN_DISABLED', '此工作区已停用 AI 接入插件。');
  return settings;
}

export async function configureHarness(action: Parameters<Awaited<ReturnType<typeof loadAiHarness>>['configureHarness']>[1],
  project: string | undefined, binary: string, disabled?: string[]) {
  const adapter = await loadAiHarness();
  if (action === 'sync' || action === 'on') {
    const target = project ?? adapter.activeHarnessProject();
    if (target) requireHarnessPlugin(target);
  }
  return adapter.configureHarness({
    managedEntry: fileURLToPath(new URL('../mcp/managed.js', import.meta.url)), atomicJson,
  }, action, project, binary, disabled);
}

export async function configureDeepSeek(projectRoot: string, disableFlag?: string, cacheDir?: string, externalMcp?: string[]) {
  const settings = requireHarnessPlugin(projectRoot, cacheDir);
  if (settings.values.deepseekProjectOverlay === false) {
    throw new PluginError('PLUGIN_CONFIG_INVALID', '此工作区的 AI 接入插件已关闭 DeepSeek 项目启动配置。');
  }
  return (await loadAiHarness()).configureDeepSeek({
    server: fileURLToPath(new URL('../mcp/server.js', import.meta.url)),
    workspace: (project, cacheBase) => new ShadowWorkspace(project, cacheBase).paths,
    atomicJson, externalMcpServers,
  }, projectRoot, disableFlag, cacheDir, externalMcp);
}

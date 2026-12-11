import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PluginDoctorCheck } from '@shadow/protocol';
import { loadPluginModule } from './adapters.js';

export const GIT_SAFETY_ID = 'git-safety';
export const PORT_RADAR_ID = 'port-radar';

export function devopsManifest(id: string): URL {
  const parent = new URL('../../../', import.meta.url);
  const base = path.basename(fileURLToPath(parent)) === 'modules' ? '../plugins/' : 'plugins/';
  return new URL(base + id + '/plugin.json', parent);
}

export function loadGitSafety() {
  return loadPluginModule<typeof import('../../../../plugins/git-safety/dist/index.js')>(
    new URL('./dist/index.js', devopsManifest(GIT_SAFETY_ID)),
  );
}

export async function doctorGitSafety(projectRoot: string, signal: AbortSignal) {
  await loadGitSafety();
  const { doctor } = await loadPluginModule<{ doctor(root: string, signal: AbortSignal): Promise<PluginDoctorCheck[]> }>(
    new URL('./doctor.mjs', devopsManifest(GIT_SAFETY_ID)),
  );
  return doctor(projectRoot, signal);
}

export async function doctorPortRadar(signal: AbortSignal) {
  const { doctor } = await loadPluginModule<{ doctor(signal: AbortSignal): Promise<PluginDoctorCheck[]> }>(
    new URL('./doctor.mjs', devopsManifest(PORT_RADAR_ID)),
  );
  return doctor(signal);
}

import fs from 'node:fs';
import path from 'node:path';
import { loadPluginModule } from './adapters.js';

export const FRONTEND_DIAGNOSTICS_ID = 'frontend-diagnostics';
export const FRONTEND_DIAGNOSTICS_MANIFEST = new URL('../../../plugins/frontend-diagnostics/plugin.json', import.meta.url);

export function loadFrontendDiagnostics() {
  return loadPluginModule<typeof import('../../../plugins/frontend-diagnostics/dist/index.js')>(
    new URL('./dist/index.js', FRONTEND_DIAGNOSTICS_MANIFEST),
  );
}

export function isFrontendConfig(name: string): boolean {
  return /^(?:package\.json|tsconfig(?:\..+)?\.json|\.oxlintrc\.jsonc?|\.eslintrc(?:\..*)?|eslint\.config\..+)$/.test(name);
}

export function hasFrontendConfig(root: string): boolean {
  const pending = [{ dir: root, depth: 0 }];
  for (let entry = pending.pop(); entry; entry = pending.pop()) {
    let children: fs.Dirent[];
    try {
      children = fs.readdirSync(entry.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    if (children.some(child => child.isFile() && isFrontendConfig(child.name))) return true;
    if (entry.depth >= 3) continue;
    for (const child of children) {
      if (child.isDirectory() && !child.name.startsWith('.') &&
        !['node_modules', 'target', 'dist', 'build', 'vendor', 'coverage'].includes(child.name)) {
        pending.push({ dir: path.join(entry.dir, child.name), depth: entry.depth + 1 });
      }
    }
  }
  return false;
}

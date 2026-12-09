import { PluginError } from '@shadow/protocol';

export const LANHU_MANIFEST = new URL('../../../plugins/lanhu-design/plugin.json', import.meta.url);
const lanhuAdapter = new URL('./src/adapter.mjs', LANHU_MANIFEST);

export async function loadPluginModule<T>(entry: URL): Promise<T> {
  try {
    return await import(entry.href) as T;
  } catch {
    throw new PluginError('PLUGIN_RUNTIME_UNAVAILABLE', 'Plugin runtime adapter could not be loaded.');
  }
}

export function loadLanhuAdapter() {
  return loadPluginModule<typeof import('../../../plugins/lanhu-design/src/adapter.mjs')>(lanhuAdapter);
}

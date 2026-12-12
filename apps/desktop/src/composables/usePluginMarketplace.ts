import { pluginIssue } from '../modules/pluginMarketplace';
import { computed, shallowRef, watch } from 'vue';
import {
  createPluginMarketplaceApi,
  type MarketplaceOperation,
  type MarketplaceResult,
} from '../services/pluginMarketplaceApi';
import { metaFor, registeredPresetIds, type RolePreset } from '../modules/pluginCatalogMeta';

export function usePluginMarketplace(projectRoot: () => string) {
  const api = createPluginMarketplaceApi();
  const result = shallowRef<Pick<MarketplaceResult, 'source' | 'snapshot'> | null>(null);
  const busy = shallowRef(false);
  const error = shallowRef('');
  const plugins = computed(() => result.value?.snapshot.plugins ?? []);
  const workspaceTabs = computed(() => plugins.value.flatMap(plugin => {
    const meta = metaFor(plugin.id);
    if (plugin.enabled && !meta && plugin.navSlot) return [{ id: 'plugin/' + plugin.navSlot.route, label: plugin.navSlot.title, notice: pluginIssue(plugin)?.label }];
    return plugin.enabled && meta?.surface === 'tab' && meta.page
      ? [{ id: meta.page, label: meta.label, notice: pluginIssue(plugin)?.label }] : [];
  }));
  const pins = shallowRef<string[]>([]);
  const order = shallowRef<string[]>([]);
  const sortedTabs = computed(() => {
    const ids = [...pins.value, ...order.value, ...workspaceTabs.value.map(t => t.id)];
    return [...workspaceTabs.value].sort((a,b) => ids.indexOf(a.id) - ids.indexOf(b.id));
  });
  function arrange(id: string, action: 'pin' | 'left' | 'right') {
    if (action === 'pin') {
      pins.value = pins.value.includes(id) ? pins.value.filter(p => p !== id) : [id, ...pins.value];
      return;
    }
    const pinned = pins.value.includes(id);
    const list = sortedTabs.value.filter(t => pins.value.includes(t.id) === pinned).map(t => t.id);
    const index = list.indexOf(id);
    const other = index + (action === 'left' ? -1 : 1);
    if (index < 0 || other < 0 || other >= list.length) return;
    [list[index], list[other]] = [list[other], list[index]];
    const pref = pinned ? pins : order;
    pref.value = [...list, ...pref.value.filter(p => !list.includes(p))];
  }
  let generation = 0;
  let polling = false;
  let workspaceGeneration = 0;

  async function run(operation: MarketplaceOperation): Promise<MarketplaceResult | undefined> {
    if (busy.value) return;
    const current = ++generation;
    busy.value = true;
    error.value = '';
    try {
      const response = await api.request(projectRoot(), operation);
      if (current !== generation) return;
      result.value = { source: response.source, snapshot: response.snapshot };
      error.value = response.warning ?? '';
      return response;
    } catch (cause) {
      if (current === generation) error.value = cause instanceof Error ? cause.message : String(cause);
    } finally {
      if (current === generation) busy.value = false;
    }
  }

  function refresh() {
    if (api.native && !projectRoot().trim()) return;
    return run({ action: 'snapshot' });
  }

  async function poll() {
    if (polling || busy.value || result.value?.source !== 'ipc') return;
    const current = generation;
    polling = true;
    try {
      const response = await api.request(projectRoot(), { action: 'snapshot' });
      if (current === generation) {
        result.value = { source: response.source, snapshot: response.snapshot };
        error.value = '';
      }
    } catch (cause) {
      if (current === generation) error.value = cause instanceof Error ? cause.message : String(cause);
    } finally {
      polling = false;
    }
  }

  watch(projectRoot, () => {
    generation++;
    workspaceGeneration++;
    busy.value = false;
    result.value = null;
    error.value = '';
    void refresh();
  }, { immediate: true, flush: 'sync' });

  async function applyPreset(preset: RolePreset, append: boolean) {
    if (busy.value) return false;
    const workspace = workspaceGeneration;
    const targets = new Set(registeredPresetIds(preset, plugins.value));
    if (preset.plugins.length && !targets.size) return true;
    // Enable first so a failed dependency check does not remove the previous setup.
    const changes = plugins.value.filter(plugin => {
      const wanted = targets.has(plugin.id);
      return wanted ? !plugin.enabled : plugin.enabled && !append;
    }).sort((a, b) => Number(a.enabled) - Number(b.enabled));
    const failures: string[] = [];
    ++generation;
    busy.value = true;
    error.value = '';
    try {
      for (const plugin of changes) {
        if (workspace !== workspaceGeneration) return false;
        if (plugin.enabled && failures.length) break;
        try {
          const response = await api.request(projectRoot(), { action: 'set-enabled', pluginId: plugin.id, enabled: !plugin.enabled });
          if (workspace !== workspaceGeneration) return false;
          result.value = { source: response.source, snapshot: response.snapshot };
          if (response.warning) failures.push(plugin.name + ' · ' + response.warning);
        } catch (cause) {
          failures.push(plugin.name + ' · ' + String(cause));
        }
      }
      if (workspace !== workspaceGeneration) return false;
      error.value = failures.join('\n');
      return !failures.length;
    } finally {
      if (workspace === workspaceGeneration) busy.value = false;
    }
  }

  const sentry = (action: string, input?: Record<string, string>) => api.sentry(projectRoot(), action, input);
  return { sentry, pins, order, sortedTabs, arrange, applyPreset, result, plugins, workspaceTabs, busy, error, run, refresh, poll, needsProject: computed(() => api.native && !projectRoot().trim()) };
}

export type PluginMarketplace = ReturnType<typeof usePluginMarketplace>;

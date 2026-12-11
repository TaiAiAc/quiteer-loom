import { computed, shallowRef, watch } from 'vue';
import {
  createPluginMarketplaceApi,
  type MarketplaceOperation,
  type MarketplaceResult,
} from '../services/pluginMarketplaceApi';
import { workspacePageTabs } from '../modules/pluginMarketplace';

export function usePluginMarketplace(projectRoot: () => string) {
  const api = createPluginMarketplaceApi();
  const result = shallowRef<Pick<MarketplaceResult, 'source' | 'snapshot'> | null>(null);
  const busy = shallowRef(false);
  const error = shallowRef('');
  const plugins = computed(() => result.value?.snapshot.plugins ?? []);
  const workspaceTabs = computed(() => workspacePageTabs(plugins.value));
  let generation = 0;
  let polling = false;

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

  async function poll(onlyRoutes = false) {
    if (polling || busy.value || result.value?.source !== 'ipc') return;
    const current = generation;
    polling = true;
    try {
      const project = projectRoot();
      if (onlyRoutes) {
        const states = await api.routePluginStates(project);
        if (current !== generation || states.every(([id, enabled]) =>
          enabled === plugins.value.some(plugin => plugin.id === id && plugin.enabled))) return;
      }
      const response = await api.request(project, { action: 'snapshot' });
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
    busy.value = false;
    result.value = null;
    error.value = '';
    void refresh();
  }, { immediate: true, flush: 'sync' });

  const sentry = (action: string, input?: Record<string, string>) => api.sentry(projectRoot(), action, input);
  return { sentry, result, plugins, workspaceTabs, busy, error, run, refresh, poll, pollRoutes: () => poll(true), needsProject: computed(() => api.native && !projectRoot().trim()) };
}

export type PluginMarketplace = ReturnType<typeof usePluginMarketplace>;

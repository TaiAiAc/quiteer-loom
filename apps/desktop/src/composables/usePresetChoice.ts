import { computed, shallowRef } from 'vue';
import { registeredPresetIds, type RolePreset } from '../modules/pluginCatalogMeta';

export function usePresetChoice(
  catalog: () => readonly { id: string; name: string; enabled: boolean }[],
  apply: (preset: RolePreset, append: boolean) => void,
) {
  const pending = shallowRef<RolePreset>();
  const closing = computed(() => {
    if (!pending.value) return [];
    const targets = new Set(registeredPresetIds(pending.value, catalog()));
    return targets.size ? catalog().filter(plugin => plugin.enabled && !targets.has(plugin.id)) : [];
  });
  function cancel() { pending.value = undefined; }
  function confirm(append: boolean) {
    const preset = pending.value;
    cancel();
    if (preset) apply(preset, append);
  }
  function choose(preset: RolePreset) {
    pending.value = preset;
    if (!closing.value.length) confirm(true);
  }
  return { pending, closing, choose, confirm, cancel };
}

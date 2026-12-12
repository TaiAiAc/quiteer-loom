import { ref, watch } from 'vue';
import { ROLE_PRESETS, type RolePreset } from '../modules/pluginCatalogMeta';

export function useRoleOnboarding(project: () => string, ready: () => boolean, apply: (preset: RolePreset) => Promise<void>) {
  const open = ref(false);
  const completed = ref(false);
  const pendingPreset = ref('');

  function dismiss() {
    open.value = false;
    completed.value = true;
    pendingPreset.value = '';
  }

  function select(preset: RolePreset) {
    dismiss();
    pendingPreset.value = preset.id;
  }

  watch([pendingPreset, project, ready], async ([id, root, available]) => {
    if (!id || !root || !available) return;
    const preset = ROLE_PRESETS.find(item => item.id === id);
    pendingPreset.value = '';
    if (preset) await apply(preset);
  });
  return { open, completed, pendingPreset, dismiss, select };
}

import { ref, watch } from 'vue';
import { ROLE_PRESETS, type RolePreset } from '../modules/pluginCatalogMeta';

export function useRoleOnboarding(project: () => string, ready: () => boolean, apply: (preset: RolePreset, append: boolean) => Promise<void>) {
  const open = ref(false);
  const completed = ref(false);
  const pendingPreset = ref('');

  function dismiss() {
    open.value = false;
    completed.value = true;
    pendingPreset.value = '';
  }

  function select(preset: RolePreset, append = true) {
    if (project()) {
      if (!ready()) return;
      dismiss();
      void apply(preset, append);
      return;
    }
    dismiss();
    pendingPreset.value = preset.id;
  }

  watch([pendingPreset, project, ready], async ([id, root, available]) => {
    if (!id || !root || !available) return;
    const preset = ROLE_PRESETS.find(item => item.id === id);
    pendingPreset.value = '';
    if (preset) await apply(preset, true);
  });
  return { open, completed, pendingPreset, dismiss, select };
}

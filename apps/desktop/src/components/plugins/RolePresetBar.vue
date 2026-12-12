<script setup lang="ts">
import { computed } from 'vue';
import PresetConfirmation from './PresetConfirmation.vue';
import { usePresetChoice } from '../../composables/usePresetChoice';
import { SButton } from '@vean/ui';
import { registeredPresetIds, ROLE_PRESETS, type RolePreset } from '../../modules/pluginCatalogMeta';
import type { PluginEntry } from '../../services/pluginMarketplaceApi';
const props = defineProps<{ plugins: PluginEntry[]; busy: boolean }>();
const emit = defineEmits<{ apply: [preset: RolePreset, append: boolean] }>();
const { pending, closing, choose, confirm, cancel } = usePresetChoice(
  () => props.plugins, (preset, append) => emit('apply', preset, append),
);
const enabled = computed(() => props.plugins.filter(p => p.enabled).map(p => p.id));
const matched = computed(() => ROLE_PRESETS.find(preset => {
  const targets = registeredPresetIds(preset, props.plugins);
  return targets.length > 0 && enabled.value.length === targets.length && targets.every(id => enabled.value.includes(id));
}));
</script>
<template>
  <section aria-label="岗位快捷预设" class="section-stack">
    <strong>{{ matched?.label ?? '自定义组合' }}</strong>
    <div class="inline-group">
      <SButton v-for="preset in ROLE_PRESETS" :key="preset.id" size="sm" variant="outline" :aria-pressed="preset.id === matched?.id" :disabled="busy" @click="choose(preset)">{{ preset.label }}</SButton>
    </div>
    <PresetConfirmation v-if="pending" :closing="closing" :busy="busy" @confirm="confirm" @cancel="cancel" />
  </section>
</template>

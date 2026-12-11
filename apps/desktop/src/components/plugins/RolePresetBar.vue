<script setup lang="ts">
import { computed, ref } from 'vue';
import { SButton } from '@vean/ui';
import { registeredPresetIds, ROLE_PRESETS, type RolePreset } from '../../modules/pluginCatalogMeta';
import type { PluginEntry } from '../../services/pluginMarketplaceApi';
const props = defineProps<{ plugins: PluginEntry[]; busy: boolean }>();
const emit = defineEmits<{ apply: [preset: RolePreset, append: boolean] }>();
const pending = ref<RolePreset>();
const enabled = computed(() => props.plugins.filter(p => p.enabled).map(p => p.id));
const matched = computed(() => ROLE_PRESETS.find(preset => {
  const targets = registeredPresetIds(preset, props.plugins);
  return targets.length > 0 && enabled.value.length === targets.length && targets.every(id => enabled.value.includes(id));
}));
function choose(preset: RolePreset) {
  const targets = registeredPresetIds(preset, props.plugins);
  if (targets.length && enabled.value.some(id => !targets.includes(id))) pending.value = preset;
  else apply(preset, true);
}
function apply(preset: RolePreset, append: boolean) {
  pending.value = undefined;
  emit('apply', preset, append);
}
</script>
<template>
  <section aria-label="岗位快捷预设" class="section-stack">
    <strong>{{ matched?.label ?? '自定义组合' }}</strong>
    <div class="inline-group">
      <SButton v-for="preset in ROLE_PRESETS" :key="preset.id" size="sm" variant="outline" :aria-pressed="preset.id === matched?.id" :disabled="busy" @click="choose(preset)">{{ preset.label }}</SButton>
    </div>
    <div v-if="pending" class="inline-group" role="group" aria-label="确认应用岗位预设">
      <span>覆盖将关闭组合以外的插件。</span>
      <SButton size="sm" @click="apply(pending, false)">覆盖</SButton>
      <SButton size="sm" @click="apply(pending, true)">仅追加</SButton>
      <SButton size="sm" variant="ghost" @click="pending = undefined">取消</SButton>
    </div>
  </section>
</template>

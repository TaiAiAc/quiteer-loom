<script setup lang="ts">
import { computed, ref } from 'vue';
import { SButton, useTheme } from '@vean/ui';
import PresetConfirmation from './plugins/PresetConfirmation.vue';
import { usePresetChoice } from '../composables/usePresetChoice';
import ModalLayer from './ModalLayer.vue';
import { ROLE_PRESETS, metaFor, registeredPresetIds, type RolePreset } from '../modules/pluginCatalogMeta';
const props = defineProps<{ catalog: readonly { id: string; name: string; enabled: boolean }[]; minimalDisabled: boolean }>();
const emit = defineEmits<{ enter: [preset: RolePreset, append: boolean]; dismiss: []; minimal: [] }>();
const { effectiveMode, setMode } = useTheme('OnboardingModal');
const { pending, closing, choose, confirm, cancel } = usePresetChoice(
  () => props.catalog, (preset, append) => emit('enter', preset, append),
);
const selected = ref(ROLE_PRESETS[0]);
const preview = computed(() => registeredPresetIds(selected.value, props.catalog).flatMap(id => {
  const meta = metaFor(id);
  return meta?.surface === 'tab' ? [meta.label] : [];
}));
</script>
<template>
  <ModalLayer class="role-onboarding" aria-label="选择岗位预设" @dismiss="emit('dismiss')">
    <header><span class="loom-brand-mark" aria-hidden="true" /><strong>Quiteer Loom</strong>
      <SButton size="sm" variant="ghost" @click="setMode(effectiveMode === 'dark' ? 'light' : 'dark')">切换主题</SButton>
    </header>
    <h1>选择岗位预设</h1>
    <div class="role-options">
      <SButton v-for="preset in ROLE_PRESETS.slice(0,4)" :key="preset.id" size="lg" variant="outline"
        :aria-pressed="selected.id === preset.id" :disabled="!!pending" @click="selected = preset">{{ preset.label }}</SButton>
    </div>
    <footer v-if="pending">
      <PresetConfirmation :closing="closing" :busy="minimalDisabled" @confirm="confirm" @cancel="cancel" />
    </footer>
    <footer v-else><small>将为你挂载顶栏：{{ preview.join(' · ') || '暂无' }}</small>
      <SButton variant="ghost" :disabled="minimalDisabled" @click="emit('minimal')">先以最小工作台进入</SButton>
      <SButton color="primary" :disabled="minimalDisabled" @click="choose(selected)">进入工作区</SButton>
    </footer>
  </ModalLayer>
</template>
<style scoped>
.role-onboarding { inline-size:min(760px,calc(100vw - 2rem)); padding:clamp(1rem,3vw,2rem); }
header,footer { display:flex; align-items:center; flex-wrap:wrap; gap:.6rem; }
header strong, footer small { margin-inline-end:auto; }
.role-options { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:.75rem; margin:1.4rem 0; }
.role-options [aria-pressed=true] { border-color:var(--loom-ink); }
</style>

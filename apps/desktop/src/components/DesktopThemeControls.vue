<script setup lang="ts">
import { SButton, SPopover, SSegment, SSeparator, SSlider, SSwitch, SThemeBaseSelect, SThemeModeSegment, SThemePrimarySelect, toast, useTheme, useThemeSettings } from '@vean/ui';
import { computed, watch } from 'vue';
import { dbSetSetting } from '../composables/useShadowBridge';
import { defaultBrandColors, defaultPrimaryPalette, releaseBrandColors } from '../desktop-theme';

const { mode, effectiveMode, customPresets, appliedPresetName, setMode, primary: palette, radius, theme, setThemeState } = useTheme('DesktopThemeControls');
const radiusSteps = ['2xs', 'xs', 'sm', 'md', 'lg', 'xl', '2xl', '3xl', '4xl'] as const;
const radiusIndex = computed(() => {
  const index = radiusSteps.findIndex(step => step === radius.value);
  return [index >= 0 ? index : radiusSteps.indexOf('md')];
});
const borderPercent = computed(() => [Math.round((theme.value.borderOpacity ?? 1) * 100)]);
const surfaces = [{ value: 'layered', label: '分层' }, { value: 'flat', label: '平面' }] as const;
const { reset, commit } = useThemeSettings({ apply: setThemeState });

function updateRadius([index]: number[]) {
  const step = radiusSteps[index];
  if (step) radius.value = step;
}

function resetTheme() {
  reset();
  commit();
}

watch(palette, (primary, previous) => {
  const overrides = theme.value.overrides;
  if (previous !== defaultPrimaryPalette || primary === previous || !overrides) return;
  if (overrides.light?.primary !== defaultBrandColors.light?.primary && overrides.dark?.primary !== defaultBrandColors.dark?.primary) return;
  setThemeState({ overrides: releaseBrandColors(overrides) });
}, { flush: 'post' });

watch([theme, mode, customPresets, appliedPresetName], ([options, preference, presets, applied]) => {
  const snapshot = JSON.stringify({ v: 2, options, mode: preference, presets, appliedPreset: applied ?? undefined });
  void dbSetSetting('desktopTheme', snapshot).catch(err => toast.error(String(err)));
}, { deep: true, flush: 'post' });
</script>

<template>
  <div class="sidebar-setting">
    <span>夜间模式</span>
    <SSwitch size="sm" color="primary" :control-props="{ 'aria-label': '切换夜间模式' }"
      :model-value="effectiveMode === 'dark'" @update:model-value="dark => setMode(dark ? 'dark' : 'light')" />
  </div>
  <SPopover placement="right-end">
    <template #trigger>
      <SButton variant="outline" size="sm" class="full-width">主题配色</SButton>
    </template>
    <div class="theme-settings field-focus-gutter" role="group" aria-label="主题设置">
      <div class="theme-setting">
        <span>显示模式</span>
        <SThemeModeSegment size="sm" :list-props="{ 'aria-label': '显示模式' }" />
      </div>
      <div class="theme-setting">
        <span>基础色</span>
        <SThemeBaseSelect size="sm" :simple="false" />
      </div>
      <div class="theme-setting">
        <span>主色</span>
        <SThemePrimarySelect size="sm" :simple="false" />
      </div>
      <div class="theme-setting">
        <span>圆角</span>
        <SSlider class="theme-slider" size="sm" :model-value="radiusIndex" :max="radiusSteps.length - 1" :step="1"
          :thumb-props="{ 'aria-label': '圆角' }" @update:model-value="updateRadius" />
      </div>
      <div class="theme-setting">
        <span>边框不透明度</span>
        <SSlider class="theme-slider" size="sm" :model-value="borderPercent" :max="100" :step="5"
          :thumb-props="{ 'aria-label': '边框不透明度' }"
          @update:model-value="([percent]) => setThemeState({ borderOpacity: percent / 100 })" />
      </div>
      <div class="theme-setting">
        <span>表面样式</span>
        <SSegment size="sm" :model-value="theme.surfaceStyle ?? 'layered'" :items="[...surfaces]"
          :list-props="{ 'aria-label': '表面样式' }"
          @update:model-value="value => setThemeState({ surfaceStyle: value })" />
      </div>
      <SSeparator />
      <SButton size="sm" variant="outline" @click="resetTheme">重置主题</SButton>
    </div>
  </SPopover>
</template>

<style scoped>
.theme-settings {
  display: grid;
  gap: 0.75rem;
  inline-size: min(22rem, calc(100vw - 3rem));
  max-block-size: calc(100dvh - 3rem);
  overflow-y: auto;
}

.theme-setting {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1.4fr);
  align-items: center;
  gap: 0.75rem;
}

.theme-slider {
  inline-size: auto;
  min-inline-size: 0;
  margin-inline: 0.25rem;
}
</style>

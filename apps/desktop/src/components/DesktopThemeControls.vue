<script setup lang="ts">
import { SButton, SPopover, SSwitch, SThemeCustomizer, useTheme } from '@vean/ui';
import { shallowRef, watch } from 'vue';
import { defaultBrandColors, defaultPrimaryPalette } from '../desktop-theme';

const { effectiveMode, setMode, theme, setThemeState } = useTheme('DesktopThemeControls');
const customizerVersion = shallowRef(0);

watch(theme, ({ primary, overrides }) => {
  if (primary === defaultPrimaryPalette || !overrides) return;

  // Selecting a new palette releases the initial brand colors and keeps user edits.
  const nextOverrides = { light: { ...overrides.light }, dark: { ...overrides.dark } };
  let changed = false;
  for (const mode of ['light', 'dark'] as const) {
    for (const token of ['primary', 'primary-foreground'] as const) {
      const initialColor = defaultBrandColors[mode]?.[token];
      if (!initialColor || nextOverrides[mode][token] !== initialColor) continue;
      delete nextOverrides[mode][token];
      changed = true;
    }
  }
  if (changed) {
    setThemeState({ overrides: nextOverrides });
    // VeanUI 0.51.5 snapshots custom overrides when the editor mounts.
    customizerVersion.value += 1;
  }
}, { flush: 'post' });
</script>

<template>
  <div class="sidebar-setting">
    <span>{{ effectiveMode === 'dark' ? '夜间' : '浅色' }}</span>
    <SSwitch
      :model-value="effectiveMode === 'dark'"
      :control-props="{ 'aria-label': '切换夜间模式' }"
      size="xs"
      color="primary"
      @update:model-value="(enabled) => setMode(enabled ? 'dark' : 'light')"
    />
  </div>
  <SPopover placement="right-end">
    <template #trigger>
      <SButton variant="pure" size="xs" class="full-width">主题配色</SButton>
    </template>
    <SThemeCustomizer
      :key="customizerVersion"
      :sections="['mode', 'palette', 'radius', 'advanced']"
      :class="$style.customizer"
      size="sm"
    />
  </SPopover>
</template>

<style module>
.customizer {
  inline-size: min(28rem, calc(100vw - 2rem));
  block-size: min(28rem, calc(100vh - 2rem));
}
</style>

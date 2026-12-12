<script setup lang="ts">
import { SButton, SIcon, SPopover, SSegment, SSelect, SSeparator, SSlider, toast, useTheme, useThemeSettings } from '@vean/ui';
import { computed, watch } from 'vue';
import { pluginIcon } from './plugins/pluginIcons';
import { dbSetSetting } from '../composables/useShadowBridge';
import { defaultBrandColors, defaultPrimaryPalette, desktopThemeDefaults, releaseBrandColors, restoreBrandColors } from '../desktop-theme';

const {
  mode, effectiveMode, customPresets, appliedPresetName, resetPreset,
  base, primary, radius, theme, setThemeState,
} = useTheme('DesktopThemeControls');
const modes = [
  { value: 'light', label: '浅色' }, { value: 'dark', label: '深色' }, { value: 'auto', label: '跟随系统' },
] as const;
type Palette = typeof primary.value;
const bases = {
  neutral: '中性灰', zinc: '锌灰', slate: '岩蓝灰', mist: '雾灰', gray: '冷灰',
  stone: '砂岩灰', taupe: '暖灰', olive: '橄榄灰', mauve: '紫灰',
};
const accents = {
  ...bases, olive: '雾松绿', emerald: '翡翠绿', teal: '青碧', cyan: '湖蓝', sky: '天蓝',
  blue: '蔚蓝', indigo: '靛蓝', violet: '紫罗兰', purple: '兰紫', fuchsia: '洋红',
  pink: '樱粉', rose: '玫瑰红', red: '朱红', orange: '橘橙', amber: '琥珀',
  yellow: '明黄', lime: '青柠', green: '草绿',
} satisfies Record<Palette, string>;
const favorites = ['olive', 'teal', 'sky', 'blue', 'indigo', 'violet', 'rose', 'amber', 'neutral'] as const;
function paletteOptions(labels: Partial<Record<Palette, string>>) {
  return (Object.keys(labels) as Palette[]).map(value => ({ value, label: labels[value]! }));
}
const baseOptions = paletteOptions(bases);
const accentOptions = paletteOptions(accents);
const previewColors = computed(() => ({
  '--preview-light': `hsl(var(--${base.value}-100))`,
  '--preview-dark': `hsl(var(--${base.value}-800))`,
  '--preview-sheet': `hsl(var(--${base.value}-900))`,
}));

function swatch(value: Palette) {
  if (value === primary.value) return 'hsl(var(--primary))';
  if (value === defaultPrimaryPalette) return defaultBrandColors[effectiveMode.value]?.primary;
  const level = Object.hasOwn(bases, value) ? (effectiveMode.value === 'dark' ? 200 : 800) : 500;
  return `hsl(var(--${value}-${level}))`;
}

function baseSwatch(value: Palette) {
  return `linear-gradient(90deg, hsl(var(--${value}-300)) 33%, hsl(var(--${value}-500)) 33% 67%, hsl(var(--${value}-800)) 67%)`;
}

const radiusSteps = ['2xs', 'xs', 'sm', 'md', 'lg', 'xl', '2xl', '3xl', '4xl'] as const;
const radiusIndex = computed(() => {
  const index = radiusSteps.findIndex(step => step === radius.value);
  return [index >= 0 ? index : radiusSteps.indexOf('md')];
});
const borderPercent = computed(() => [Math.round((theme.value.borderOpacity ?? 1) * 100)]);
const surfaces = [{ value: 'layered', label: '分层' }, { value: 'flat', label: '平面' }] as const;
const { reset, setState, commit } = useThemeSettings({ apply: setThemeState });

function updateRadius([index]: number[]) {
  const step = radiusSteps[index];
  if (step) radius.value = step;
}

function resetTheme() {
  reset();
  resetPreset();
  setState({ ...desktopThemeDefaults, mode: mode.value });
  commit();
}

function selectPrimary(value: Palette) {
  const overrides = theme.value.overrides;
  if (value === defaultPrimaryPalette) {
    setThemeState({ primary: value, overrides: restoreBrandColors(overrides) });
  } else if (primary.value === defaultPrimaryPalette && overrides) {
    setThemeState({ primary: value, overrides: releaseBrandColors(overrides) });
  } else {
    primary.value = value;
  }
}

// Vean emits identical dark backgrounds for both surface styles.
watch(() => theme.value.surfaceStyle, (style, _, onCleanup) => {
  if (style !== 'flat') return;
  document.documentElement.dataset.loomFlat = '';
  onCleanup(() => { delete document.documentElement.dataset.loomFlat; });
}, { immediate: true });

watch([theme, mode, customPresets, appliedPresetName], ([options, preference, presets, applied]) => {
  const snapshot = JSON.stringify({ v: 2, options, mode: preference, presets, appliedPreset: applied ?? undefined });
  void dbSetSetting('desktopTheme', snapshot).catch(err => toast.error(String(err)));
}, { deep: true, flush: 'post' });

// Older versions only restored the palette key when switching back to olive.
if (primary.value === defaultPrimaryPalette && !appliedPresetName.value
  && (!theme.value.overrides?.light?.primary || !theme.value.overrides?.dark?.primary)) {
  selectPrimary(defaultPrimaryPalette);
}
</script>

<template>
  <SPopover class="desktop-theme-popup" placement="bottom-end">
    <template #trigger>
      <SButton variant="ghost" color="secondary" size="sm" aria-label="主题设置" title="主题设置"><SIcon :icon="pluginIcon(effectiveMode === 'dark' ? 'lucide:moon' : 'lucide:sun')" /></SButton>
    </template>
    <div class="theme-settings field-focus-gutter" role="group" aria-label="主题设置">
      <header class="theme-heading">
        <strong>主题设置</strong>
        <SButton size="sm" color="secondary" variant="ghost" @click="resetTheme">
          <SIcon :icon="pluginIcon('lucide:refresh-cw')" aria-hidden="true" />重置主题
        </SButton>
      </header>
      <SSegment v-model="mode" class="theme-modes" :style="previewColors" size="sm" fill="full" :items="[...modes]"
        :enable-indicator="false" :list-props="{ 'aria-label': '显示模式' }">
        <template #item="{ label, value }">
          <span aria-hidden="true" class="mode-preview" :data-mode="value"></span>
          {{ label }}
        </template>
      </SSegment>
      <SSeparator />
      <div class="theme-setting">
        <span>主色</span>
        <SSelect size="sm" :model-value="primary" :items="accentOptions" :trigger-props="{ 'aria-label': '主色' }"
          :show-trigger-icon="false" @update:model-value="selectPrimary">
          <template #trigger-leading><i class="color-dot" :style="{ background: swatch(primary) }" /></template>
          <template #item-leading="{ item }"><i class="color-dot" :style="{ background: swatch(item.value) }" /></template>
        </SSelect>
      </div>
      <div class="theme-colors" role="group" aria-label="常用主色">
        <SButton v-for="value in favorites" :key="value" size="sm" color="secondary" variant="ghost"
          :title="accents[value]" :aria-label="accents[value]" :aria-pressed="primary === value"
          :style="{ '--swatch': swatch(value) }" @click="selectPrimary(value)" />
      </div>
      <div class="theme-setting">
        <span>基础色</span>
        <SSelect v-model="base" size="sm" :items="baseOptions" :trigger-props="{ 'aria-label': '基础色' }" :show-trigger-icon="false">
          <template #trigger-leading><i class="color-dot base" :style="{ background: baseSwatch(base) }" /></template>
          <template #item-leading="{ item }"><i class="color-dot base" :style="{ background: baseSwatch(item.value) }" /></template>
        </SSelect>
      </div>
      <SSeparator />
      <div class="theme-setting">
        <span>圆角</span>
        <SSlider class="theme-slider" size="sm" :model-value="radiusIndex" :max="radiusSteps.length - 1" :step="1"
          :thumb-props="{ 'aria-label': '圆角', 'aria-valuetext': radius }" @update:model-value="updateRadius" />
        <output>{{ radius }}</output>
      </div>
      <div class="theme-setting">
        <span>边框不透明度</span>
        <SSlider class="theme-slider" size="sm" :model-value="borderPercent" :max="100" :step="5"
          :thumb-props="{ 'aria-label': '边框不透明度' }"
          @update:model-value="([percent]) => setThemeState({ borderOpacity: percent / 100 })" />
        <output>{{ borderPercent[0] }}%</output>
      </div>
      <div class="theme-setting">
        <span>表面样式</span>
        <SSegment size="sm" fill="full" :model-value="theme.surfaceStyle ?? 'layered'" :items="[...surfaces]"
          :list-props="{ 'aria-label': '表面样式' }"
          @update:model-value="value => setThemeState({ surfaceStyle: value })" />
      </div>
    </div>
  </SPopover>
</template>

<style scoped>
:global(.desktop-theme-popup[data-vean-popover-popup]) {
  padding: 12px;
  border-radius: 16px;
  border-color: var(--loom-dialog-line);
  background: hsl(var(--popover));
  box-shadow: 0 16px 48px #0003, 0 4px 12px #0001;
}

.theme-settings {
  display: grid;
  gap: 14px;
  inline-size: min(22rem, calc(100vw - 2.75rem));
  max-block-size: min(calc(100dvh - 3rem), calc(var(--vean-popover-available-height, 100dvh) - 2rem));
  overflow-y: auto;
  color: var(--loom-detail);
  font: 13px/1.5 var(--loom-sans);
  scrollbar-width: thin;
}

.theme-heading, .theme-colors {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.theme-heading strong { font-size: 15px; color: var(--loom-ink); }
.theme-heading button { gap: 6px; color: var(--loom-muted); font-weight: 500; }
.theme-heading button:hover { color: var(--loom-ink); }

.theme-modes :deep([role="tablist"]) {
  padding: 0;
  gap: 10px;
  background: transparent;
}
.theme-modes :deep([role="tab"]) {
  padding: 0;
  flex-direction: column;
  min-inline-size: 0;
  background: transparent;
  color: var(--loom-muted);
  box-shadow: none;
}
.theme-modes :deep([aria-selected="true"]) { color: var(--loom-ink); font-weight: 600; }
.mode-preview {
  --canvas: var(--preview-light);
  --sheet: #fff;
  --bar: #d8d9de;
  display: block;
  width: 100%;
  height: 56px;
  border-radius: 8px;
  box-shadow: inset 0 0 0 1px #80808040;
  background:
    linear-gradient(var(--loom-accent) 0 0) 7% 36% / 17% 5px,
    linear-gradient(var(--bar) 0 0) 7% 57% / 17% 4px,
    linear-gradient(var(--bar) 0 0) 7% 76% / 12% 4px,
    linear-gradient(var(--bar) 0 0) 45% 42% / 36% 4px,
    linear-gradient(var(--bar) 0 0) 54% 63% / 47% 4px,
    linear-gradient(var(--sheet) 0 0) right bottom / 74% 77%,
    var(--canvas);
  background-repeat: no-repeat;
}
.mode-preview[data-mode="dark"] {
  --canvas: var(--preview-dark);
  --sheet: var(--preview-sheet);
  --bar: color-mix(in srgb, var(--preview-dark) 80%, white);
}
.mode-preview[data-mode="auto"] {
  --canvas: linear-gradient(90deg, var(--preview-light) 50%, var(--preview-dark) 50%);
  --sheet: transparent;
}
.theme-modes :deep([role="tab"]:not([aria-selected="true"]):hover) .mode-preview { outline: 1px solid var(--loom-muted); }
.theme-modes :deep([aria-selected="true"]) .mode-preview,
.theme-modes :deep([role="tab"]:focus-visible) .mode-preview { outline: 2px solid var(--loom-accent); outline-offset: 2px; }

.color-dot {
  inline-size: 13px;
  block-size: 13px;
  border-radius: 50%;
  box-shadow: inset 0 0 0 1px #80808026;
}
.color-dot.base { inline-size: 24px; border-radius: 4px; }
.theme-colors button {
  position: relative;
  background: transparent;
  padding: 0;
  border: 0;
  width: 30px;
  height: 30px;
  border-radius: 50%;
}
.theme-colors button::before {
  content: "";
  inline-size: 72%;
  aspect-ratio: 1;
  background: var(--swatch);
  border-radius: 50%;
}
.theme-colors button:hover { background: var(--loom-raised); }
.theme-colors button:focus-visible { outline: 2px solid var(--loom-ink); outline-offset: 1px; }
.theme-colors button[aria-pressed="true"] { box-shadow: inset 0 0 0 2px var(--swatch); }
.theme-colors button[aria-pressed="true"]::after {
  content: "";
  position: absolute;
  width: 6px;
  height: 10px;
  border: solid hsl(var(--primary-foreground));
  border-width: 0 2px 2px 0;
  transform: translateY(-1px) rotate(45deg);
}

.theme-setting {
  display: grid;
  grid-template-columns: minmax(6rem, 1fr) minmax(0, 1.2fr) 3rem;
  align-items: center;
  gap: 8px;
}
.theme-setting > :nth-child(2):last-child { grid-column: 2 / -1; }
.theme-setting :deep([role="combobox"]) { color: var(--loom-ink); font-size: 13px; }
.theme-setting :deep([role="combobox"])::after {
  content: "";
  width: 6px;
  height: 6px;
  margin-inline: auto 4px;
  border: solid var(--loom-muted);
  border-width: 0 1.5px 1.5px 0;
  transform: translateY(-2px) rotate(45deg);
}
.theme-setting output { text-align: end; color: var(--loom-muted); font: 12px var(--loom-mono); }

.theme-slider {
  inline-size: auto;
  min-inline-size: 0;
  margin-inline: 0.25rem;
}
</style>

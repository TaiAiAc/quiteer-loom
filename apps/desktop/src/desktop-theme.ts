import type { ConfigProviderThemeOptions } from '@vean/ui';

type Overrides = NonNullable<ConfigProviderThemeOptions['overrides']>;
const modes = ['light', 'dark'] as const;
export const defaultPrimaryPalette = 'olive';
export const themeKey = '__VEAN_THEME';
const sidebarColors = {
  'sidebar-primary': 'token.primary',
  'sidebar-primary-foreground': 'token.primary-foreground',
} as const;

export const defaultBrandColors: Overrides = {
  light: { ...sidebarColors, primary: 'hsl(149.362 19.502% 52.745%)', 'primary-foreground': 'neutral.950' },
  dark: { ...sidebarColors, primary: 'hsl(150 20.69% 54.51%)' },
};

export const desktopThemeDefaults = {
  base: 'zinc', primary: defaultPrimaryPalette, overrides: defaultBrandColors,
} satisfies ConfigProviderThemeOptions;

export function defaultDesktopTheme(mode?: string) {
  return JSON.stringify({ v: 2, options: desktopThemeDefaults,
    mode: mode === 'light' ? 'light' : 'dark' });
}

export function storedDesktopTheme(raw: string | null) {
  if (!raw) return;
  try {
    const data = JSON.parse(raw);
    if (data?.v !== 2 || !isRecord(data.options)) return;
    const { style: _style, ...settings } = data;
    return JSON.stringify(settings);
  } catch { return; }
}

// These complete token groups shipped as static provider props in older releases.
const legacy = {
  light: { primary: '#5a9e7c', 'primary-foreground': '#ffffff', success: '#5a9e7c', 'success-foreground': '#ffffff', ring: '#7ec4a0', background: '#f7f8f7', card: '#ffffff', border: '#e5e8e6' },
  dark: { primary: '#63ab87', 'primary-foreground': '#0f1713', success: '#63ab87', 'success-foreground': '#0f1713', ring: '#63ab87', background: '#111412', card: '#181c1a', border: '#252b27' },
} as const;

export function releaseBrandColors(overrides: Overrides): Overrides {
  const next = { light: { ...overrides.light }, dark: { ...overrides.dark } };
  for (const mode of modes) {
    for (const key of ['primary', 'primary-foreground'] as const) {
      if (next[mode][key] === defaultBrandColors[mode]?.[key]) delete next[mode][key];
    }
  }
  return next;
}

// Vean's built-in olive is a neutral palette. Restore Loom's tint on return,
// without replacing hand-edited tokens or the other mode's overrides.
export function restoreBrandColors(overrides?: Overrides): Overrides {
  const next = { light: { ...overrides?.light }, dark: { ...overrides?.dark } };
  for (const mode of modes) {
    if (!next[mode].primary) next[mode] = { ...defaultBrandColors[mode], ...next[mode] };
  }
  return next;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function migrateDesktopTheme(raw: string): string {
  let envelope: unknown;
  try { envelope = JSON.parse(raw); } catch { return raw; }
  if (!isRecord(envelope) || envelope.v !== 2 || !isRecord(envelope.options)) return raw;
  const options = envelope.options;
  if (!isRecord(options.overrides)) return raw;
  let changed = false;
  for (const mode of modes) {
    const side = options.overrides[mode];
    if (!isRecord(side)) continue;
    const old = legacy[mode];
    const surfaces = Number(side.background === old.background) + Number(side.card === old.card) + Number(side.border === old.border) >= 2;
    const accents = Number(side.primary === old.primary) + Number(side.success === old.success) + Number(side.ring === old.ring) >= 2;
    const brand = side.primary === defaultBrandColors[mode]?.primary;
    if (!surfaces && !accents && !brand) continue;
    if (surfaces || accents) {
      const keys = [
        ...(surfaces ? ['background', 'border', 'card'] as const : []),
        ...(accents ? ['primary', 'primary-foreground', 'ring', 'success', 'success-foreground'] as const : []),
      ];
      for (const key of keys) if (side[key] === old[key]) delete side[key];
      if (options.primary === 'sage') options.primary = defaultPrimaryPalette;
      if (accents && options.primary === defaultPrimaryPalette) {
        side.primary ??= defaultBrandColors[mode]?.primary;
        if (mode === 'light') side['primary-foreground'] ??= defaultBrandColors.light?.['primary-foreground'];
      }
    }
    if (brand && options.primary !== defaultPrimaryPalette) {
      delete side.primary;
      if (side['primary-foreground'] === defaultBrandColors[mode]?.['primary-foreground']) delete side['primary-foreground'];
    }
    for (const [key, value] of Object.entries(sidebarColors)) side[key] ??= value;
    changed = true;
  }
  if (!changed) return raw;
  delete envelope.style;
  return JSON.stringify(envelope);
}

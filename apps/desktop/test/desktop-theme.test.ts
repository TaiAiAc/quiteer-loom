import assert from 'node:assert/strict';
import test from 'node:test';
import { defaultBrandColors, migrateDesktopTheme, releaseBrandColors, restoreBrandColors } from '../src/desktop-theme';

test('release the old green palette and surfaces while preserving hand-edited tokens and saved presets', () => {
  const presets = { night: { primary: 'rose' } };
  const raw = JSON.stringify({
    v: 2, mode: 'auto', presets, style: 'old computed tokens',
    options: { base: 'mauve', primary: 'amber', radius: 'lg', overrides: {
      light: { primary: '#5a9e7c', success: '#5a9e7c', ring: '#7ec4a0', border: '#e5e8e6', background: '#f7f8f7', card: 'stone.200' },
      dark: { primary: 'rose.400', success: '#63ab87', ring: '#63ab87', 'sidebar-primary': 'indigo.200' },
    } },
  });
  const migrated = JSON.parse(migrateDesktopTheme(raw));
  assert.deepEqual(migrated.presets, presets);
  assert.equal(migrated.style, undefined);
  assert.equal(migrated.mode, 'auto');
  assert.deepEqual([migrated.options.base, migrated.options.primary, migrated.options.radius], ['mauve', 'amber', 'lg']);
  const { light, dark } = migrated.options.overrides;
  assert.deepEqual(light, { card: 'stone.200', 'sidebar-primary': 'token.primary', 'sidebar-primary-foreground': 'token.primary-foreground' });
  assert.deepEqual(dark, { primary: 'rose.400', 'sidebar-primary': 'indigo.200', 'sidebar-primary-foreground': 'token.primary-foreground' });
});

test('recognize a surface-only installation without erasing an unrelated custom primary', () => {
  const raw = JSON.stringify({ v: 2, options: { overrides: { dark: {
    primary: 'red.300', background: '#111412', border: '#252b27', card: '#181c1a',
  } } } });
  const { dark } = JSON.parse(migrateDesktopTheme(raw)).options.overrides;
  assert.equal(dark.primary, 'red.300');
  assert.equal(dark.card, undefined);
  assert.equal(dark.background, undefined);
  assert.equal(dark.border, undefined);
});

test('custom-only, malformed and newer theme envelopes pass through unchanged', () => {
  const custom = { v: 2, options: { overrides: { light: { primary: 'teal.500', card: '#ffffff' } } } };
  for (const raw of [JSON.stringify(custom), JSON.stringify({ ...custom, v: 3 }), 'null', '{']) {
    assert.equal(migrateDesktopTheme(raw), raw);
  }
});

test('the first palette change releases the brand but retains custom and sidebar colors', () => {
  const next = releaseBrandColors({ light: { ...defaultBrandColors.light, card: 'white' }, dark: { primary: 'red.300' } });
  assert.equal(next.light?.primary, undefined);
  assert.equal(next.light?.['primary-foreground'], undefined);
  assert.equal(next.light?.['sidebar-primary'], 'token.primary');
  assert.equal(next.light?.card, 'white');
  assert.equal(next.dark?.primary, 'red.300');
});

test('switching away and back to olive restores both brand colors', () => {
  assert.deepEqual(restoreBrandColors(releaseBrandColors(defaultBrandColors)), defaultBrandColors);
  assert.deepEqual(restoreBrandColors(), defaultBrandColors);
});

test('restoring a missing tint preserves explicit overrides in either mode', () => {
  const saved = { light: { 'primary-foreground': 'slate.900' }, dark: { primary: 'blue.300', card: 'zinc.900' } } as const;
  const restored = restoreBrandColors(saved);
  assert.equal(restored.light?.primary, defaultBrandColors.light?.primary);
  assert.equal(restored.light?.['primary-foreground'], 'slate.900');
  assert.deepEqual(restored.dark, saved.dark);
  assert.equal('primary' in saved.light, false);
});

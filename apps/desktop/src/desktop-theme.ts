import type { ConfigProviderThemeOptions } from '@vean/ui';

export const defaultPrimaryPalette = 'olive';
export const defaultBrandColors: NonNullable<ConfigProviderThemeOptions['overrides']> = {
  light: { primary: 'hsl(149.362 19.502% 52.745%)', 'primary-foreground': 'neutral.950' },
  dark: { primary: 'hsl(150 20.69% 54.51%)' },
};

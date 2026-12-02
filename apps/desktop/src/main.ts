import { createApp } from 'vue';
import '@vean/ui/styles.css';
import App from './App.vue';
import { dbGetAllSettings } from './composables/useShadowBridge';
import { defaultBrandColors, defaultPrimaryPalette } from './desktop-theme';
import './style.css';

async function mountDesktop(): Promise<void> {
  // Bootstrap old installations once. VeanUI owns every subsequent theme update.
  const themeKey = '__VEAN_THEME';
  if (!localStorage.getItem(themeKey)) {
    const localMode = localStorage.getItem('quiteer-loom:theme');
    const legacyMode = localMode ?? (await dbGetAllSettings()).theme;
    if (!localStorage.getItem(themeKey)) {
      localStorage.setItem(themeKey, JSON.stringify({
        v: 2,
        options: { base: 'neutral', primary: defaultPrimaryPalette, overrides: defaultBrandColors },
        mode: legacyMode === 'dark' ? 'dark' : 'light',
      }));
    }
  }
  createApp(App).mount('#app');
}

void mountDesktop();

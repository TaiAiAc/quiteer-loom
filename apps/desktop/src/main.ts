import { createApp } from 'vue';
import '@vean/ui/styles.css';
import App from './App.vue';
import { dbGetAllSettings, dbSetSetting } from './composables/useShadowBridge';
import { defaultDesktopTheme, migrateDesktopTheme, storedDesktopTheme, themeKey } from './desktop-theme';
import '../../shared/loom-theme.css';
import './style.css';
import './workspaces.css';

document.documentElement.dataset.loomDesktop = '';

async function mountDesktop(): Promise<void> {
  const migrationKey = 'quiteer-loom:theme-migration:1';
  const settings = await dbGetAllSettings().catch(() => null);
  const hadPreferences = Boolean(settings && Object.keys(settings).length) || Boolean(localStorage.getItem(themeKey)
    || localStorage.getItem('quiteer-loom:theme') || localStorage.getItem('quiteer_last_project'));
  const archived = storedDesktopTheme(settings?.desktopTheme ?? null);
  if (archived) localStorage.setItem(themeKey, archived);
  let saved = localStorage.getItem(themeKey) || defaultDesktopTheme(localStorage.getItem('quiteer-loom:theme') || settings?.theme);
  if (!localStorage.getItem(migrationKey)) {
    saved = migrateDesktopTheme(saved);
    localStorage.setItem(migrationKey, '1');
  }
  localStorage.setItem(themeKey, saved);
  const baseline = storedDesktopTheme(saved);
  if (settings && baseline && baseline !== settings.desktopTheme) {
    // dbSetSetting keeps a pending local copy if the native store is temporarily unavailable.
    void dbSetSetting('desktopTheme', baseline).catch(() => {});
  }
  createApp(App, { hadPreferences }).mount('#app');
}

void mountDesktop();

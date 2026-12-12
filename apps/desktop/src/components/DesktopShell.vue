<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue';
import { SButton, SIcon } from '@vean/ui';
import DynamicNavTabs from './DynamicNavTabs.vue';
import { useTheme } from '@vean/ui';
import CommandPalette, { type PaletteCommand } from './CommandPalette.vue';
import { pluginIcon } from './plugins/pluginIcons';

interface NavigationItem {
  id: string;
  label: string;
}

const props = defineProps<{
  tabs: NavigationItem[];
  dynamicTabs: { id: string; label: string; notice?: string }[];
  pins: string[];
  empty: boolean;
  destinations: NavigationItem[];
  active: string;
  version: string;
  shortcutsEnabled: boolean;
  commands: PaletteCommand[];
}>();
const emit = defineEmits<{ navigate: [id: string]; execute: [id: string]; arrange: [id: string, action: 'pin' | 'left' | 'right'] }>();

const { effectiveMode, setMode } = useTheme('DesktopShell');
const searching = ref(false);
const commands = computed<PaletteCommand[]>(() => [
  ...props.commands.filter(item => item.group === '快捷操作'),
  ...props.destinations.map((item): PaletteCommand => ({
    ...item, id: 'page:' + item.id, group: '切换页面', icon: 'lucide:panels-top-left', keywords: item.id,
  })),
  ...props.commands.filter(item => item.group !== '快捷操作'),
]);

async function execute(id: string) {
  searching.value = false;
  await nextTick();
  if (id === 'theme') setMode(effectiveMode.value === 'dark' ? 'light' : 'dark');
  else if (id.startsWith('page:')) emit('navigate', id.slice(5));
  else emit('execute', id);
}

function shortcuts(event: KeyboardEvent) {
  if (!props.shortcutsEnabled || event.defaultPrevented || event.isComposing || !(event.ctrlKey || event.metaKey)
    || event.key.toLowerCase() !== 'k' || document.querySelector('[aria-modal="true"], dialog[open]')) return;
  event.preventDefault();
  searching.value = true;
}

onMounted(() => window.addEventListener('keydown', shortcuts));
onUnmounted(() => window.removeEventListener('keydown', shortcuts));
</script>

<template>
  <div class="desktop-shell">
    <header class="loom-header">
      <div class="loom-topbar">
        <SButton class="loom-brand" size="sm" variant="ghost" aria-label="Quiteer Loom" @click="emit('navigate', 'overview')">
          <span class="loom-brand-mark" aria-hidden="true" />
          <span class="loom-brand-name">Quiteer Loom</span>
        </SButton>
        <span class="loom-slash" aria-hidden="true">/</span>
        <div class="loom-workspace"><slot name="workspace" /></div>
        <div class="loom-top-actions">
          <SButton class="loom-search" variant="outline" size="sm" @click="searching = true">
            <SIcon :icon="pluginIcon('lucide:search')" aria-hidden="true" />
            <span>搜索工作台</span><kbd v-if="shortcutsEnabled">Ctrl+K</kbd>
          </SButton>
          <slot name="actions" />
        </div>
      </div>

      <nav class="loom-nav" aria-label="工作台主导航">
        <SButton v-for="item in tabs" :key="item.id" variant="ghost" size="sm" class="loom-nav-item"
          :aria-current="active === item.id ? 'page' : undefined" @click="emit('navigate', item.id)">
          {{ item.label }}
        </SButton>
        <span v-if="dynamicTabs.length" class="tab-divider" />
        <DynamicNavTabs v-if="dynamicTabs.length" :tabs="dynamicTabs" :active="active" :pins="pins"
          @navigate="id => emit('navigate', id)" @arrange="(id, action) => emit('arrange', id, action)" />
        <SButton v-else-if="empty" size="sm" variant="outline" style="border-style:dashed" @click="emit('navigate', 'plugins-hub')">+ 添加工作区</SButton>
        <span class="loom-nav-version">{{ version }}</span>
      </nav>
    </header>

    <main class="desktop-canvas" aria-label="工作台内容">
      <slot />
    </main>

    <footer class="loom-status"><slot name="status" /></footer>

    <CommandPalette v-if="searching" :commands="commands" :version="version"
      @dismiss="searching = false" @execute="execute" />
  </div>
</template>

<style scoped>.tab-divider { height:14px; width:1px; flex:none; background:var(--loom-border); }</style>

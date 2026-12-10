<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, useTemplateRef } from 'vue';
import { SButton, SDialog, SIcon, SInput } from '@vean/ui';
import { pluginIcon } from './plugins/pluginIcons';

interface NavigationItem {
  id: string;
  label: string;
}

const props = defineProps<{
  tabs: NavigationItem[];
  destinations: NavigationItem[];
  active: string;
  version: string;
}>();
const emit = defineEmits<{ navigate: [id: string] }>();

const searching = ref(false);
const query = ref('');
const searchTrigger = useTemplateRef<InstanceType<typeof SButton>>('searchTrigger');
const searchList = useTemplateRef<HTMLElement>('searchList');
const matches = computed(() => {
  const term = query.value.trim().toLocaleLowerCase();
  return props.destinations.filter(item => (item.label + ' ' + item.id).toLocaleLowerCase().includes(term));
});

async function openSearch() {
  query.value = '';
  searching.value = true;
  await nextTick();
  searchList.value?.querySelector('input')?.focus();
}

function navigate(id: string) {
  searching.value = false;
  emit('navigate', id);
  void nextTick(() => (searchTrigger.value?.$el as HTMLElement | undefined)?.focus());
}

function shortcuts(event: KeyboardEvent) {
  if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'k') return;
  event.preventDefault();
  void openSearch();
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
          <SButton ref="searchTrigger" class="loom-search" variant="outline" size="sm" @click="openSearch">
            <SIcon :icon="pluginIcon('lucide:search')" aria-hidden="true" />
            <span>搜索工作台</span><kbd>Ctrl+K</kbd>
          </SButton>
          <slot name="actions" />
        </div>
      </div>

      <nav class="loom-nav" aria-label="工作台主导航">
        <SButton v-for="item in tabs" :key="item.id" variant="ghost" size="sm" class="loom-nav-item"
          :aria-current="active === item.id ? 'page' : undefined" @click="emit('navigate', item.id)">
          {{ item.label }}
        </SButton>
        <span class="loom-nav-version">{{ version }}</span>
      </nav>
    </header>

    <main class="desktop-canvas" aria-label="工作台内容">
      <slot />
    </main>

    <footer class="loom-status"><slot name="status" /></footer>

    <SDialog v-model:open="searching" title="搜索工作台">
      <div ref="searchList" class="loom-command-list">
        <SInput v-model="query" placeholder="搜索页面…" :control-props="{ 'aria-label': '搜索页面' }"
          @keydown.enter.prevent="matches[0] && navigate(matches[0].id)" />
        <div class="loom-command-results">
          <SButton v-for="item in matches" :key="item.id" variant="ghost" @click="navigate(item.id)">{{ item.label }}</SButton>
          <p v-if="!matches.length" role="status">没有符合条件的页面。</p>
        </div>
      </div>
    </SDialog>
  </div>
</template>

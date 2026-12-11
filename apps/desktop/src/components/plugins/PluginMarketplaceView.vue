<script setup lang="ts">
import { pluginIcon } from './pluginIcons';
import { computed, shallowRef } from 'vue';
import { SButton, SCard, SEmpty, SIcon, SInput, SSegment, STag } from '@vean/ui';
import PluginMarketplaceCard from './PluginMarketplaceCard.vue';
import { categories, type MarketplaceSnapshot, type PluginEntry, type WorkspacePage } from '../../services/pluginMarketplaceApi';

const props = defineProps<{ snapshot: MarketplaceSnapshot; busy: boolean }>();
const emit = defineEmits<{
  toggle: [id: string, enabled: boolean];
  open: [id: string, view: 'doctor' | 'config'];
  workspace: [page: WorkspacePage];
  copy: [value: string];
}>();
const query = shallowRef('');
const category = shallowRef('全部');
const categoryItems = ['全部', ...categories].map(value => ({ label: value, value }));
const filtered = computed(() => {
  const term = query.value.trim().toLowerCase();
  return props.snapshot.plugins.filter(plugin =>
    (category.value === '全部' || plugin.category === category.value)
    && [plugin.name, plugin.description, plugin.id, plugin.category].some(value => value.toLowerCase().includes(term)));
});
const recommendations = computed(() => filtered.value.filter(plugin => plugin.recommended));

function openWorkspace(plugin: PluginEntry) {
  if (plugin.uiSurface === 'workspace-page' && plugin.workspacePage && plugin.enabled) emit('workspace', plugin.workspacePage);
}
</script>

<template>
  <div class="marketplace-toolbar">
    <SInput v-model="query" clearable size="sm" class="marketplace-search" placeholder="搜索插件…"
      :control-props="{ 'aria-label': '搜索插件' }">
      <template #leading><SIcon :icon="pluginIcon('lucide:search')" aria-hidden="true" /></template>
    </SInput>
  </div>
  <div class="marketplace-categories">
    <SSegment :model-value="category" :items="categoryItems" size="sm" :list-props="{ 'aria-label': '插件分类' }"
      @update:model-value="category = String($event ?? '全部')" />
  </div>
  <SCard v-if="recommendations.length" :scrollable="false" class="marketplace-recommendation">
    <div class="marketplace-recommend-heading">
      <span class="marketplace-icon"><SIcon :icon="pluginIcon('lucide:sparkles')" aria-hidden="true" /></span>
      <div>
        <h2>根据当前项目技术栈推荐</h2>
        <small v-if="snapshot.stack.length">{{ snapshot.stack.join(' · ') }}</small>
      </div>
    </div>
    <ul class="marketplace-quick-list">
      <li v-for="plugin in recommendations" :key="plugin.id" :title="plugin.recommendation">
        <span>{{ plugin.name }}</span>
        <STag v-if="plugin.enabled" color="success" variant="soft" size="md">已启用</STag>
        <SButton v-else variant="outline" color="primary" size="sm" :disabled="busy"
          :aria-label="`快速启用 ${plugin.name}`" @click="emit('toggle', plugin.id, true)">启用</SButton>
      </li>
    </ul>
  </SCard>
  <div v-if="filtered.length" class="marketplace-grid">
    <PluginMarketplaceCard v-for="plugin in filtered" :key="plugin.id" :plugin="plugin" :busy="busy"
      @toggle="enabled => emit('toggle', plugin.id, enabled)" @open="view => emit('open', plugin.id, view)"
      @workspace="openWorkspace(plugin)" @copy="value => emit('copy', value)" />
  </div>
  <SEmpty v-else description="当前条件下没有匹配的插件。" />
</template>

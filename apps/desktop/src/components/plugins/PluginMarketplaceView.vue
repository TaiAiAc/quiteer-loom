<script setup lang="ts">
import { pluginIcon } from './pluginIcons';
import { computed, shallowRef } from 'vue';
import { SButton, SCard, SEmpty, SIcon, SInput, STag } from '@vean/ui';
import PluginMarketplaceCard from './PluginMarketplaceCard.vue';
import RolePresetBar from './RolePresetBar.vue';
import { categories, type RolePreset } from '../../modules/pluginCatalogMeta';
import { type MarketplaceSnapshot, type PluginEntry, type WorkspacePage } from '../../services/pluginMarketplaceApi';

const props = defineProps<{ snapshot: MarketplaceSnapshot; busy: boolean }>();
const emit = defineEmits<{
  apply: [preset: RolePreset, append: boolean];
  toggle: [id: string, enabled: boolean];
  open: [id: string, view: 'doctor' | 'config'];
  workspace: [page: WorkspacePage];
  copy: [value: string];
}>();
const query = shallowRef('');
const category = shallowRef('全部');
const dismissed = shallowRef(false);
const filters = computed(() => [
  { id: '全部', label: '全部', count: props.snapshot.plugins.length },
  ...Object.entries(categories).map(([id, label]) => ({ id, label, count: props.snapshot.plugins.filter(p => p.category === id).length })),
]);
const filtered = computed(() => {
  const term = query.value.trim().toLowerCase();
  return props.snapshot.plugins.filter(plugin =>
    (category.value === '全部' || plugin.category === category.value)
    && [plugin.name, plugin.description, plugin.id, plugin.category].some(value => value.toLowerCase().includes(term)));
});
const recommendations = computed(() => filtered.value.filter(plugin => plugin.recommended && !plugin.enabled));

function openWorkspace(plugin: PluginEntry) {
  if (plugin.uiSurface === 'workspace-page' && plugin.workspacePage && plugin.enabled) emit('workspace', plugin.workspacePage);
}
</script>

<template>
  <RolePresetBar :plugins="snapshot.plugins" :busy="busy" @apply="(preset, append) => emit('apply', preset, append)" />
  <div class="inline-group" role="group" aria-label="插件分类">
    <SButton v-for="item in filters" :key="item.id" variant="outline" size="sm" :aria-pressed="category === item.id" @click="category = item.id">{{ item.label }} ({{ item.count }})</SButton>
  </div>
  <div class="marketplace-toolbar">
    <SInput v-model="query" clearable size="sm" class="marketplace-search" placeholder="搜索插件…"
      :control-props="{ 'aria-label': '搜索插件' }">
      <template #leading><SIcon :icon="pluginIcon('lucide:search')" aria-hidden="true" /></template>
    </SInput>
  </div>
  <SCard v-if="snapshot.stack.length && recommendations.length && !dismissed" :scrollable="false" class="marketplace-recommendation">
    <div class="marketplace-recommend-heading">
      <span class="marketplace-icon"><SIcon :icon="pluginIcon('lucide:sparkles')" aria-hidden="true" /></span>
      <div>
        <h2>根据当前项目技术栈推荐</h2><SButton variant="ghost" size="sm" @click="dismissed = true">关闭推荐</SButton>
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

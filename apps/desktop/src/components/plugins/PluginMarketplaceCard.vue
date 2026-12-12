<script setup lang="ts">
import { pluginIcon } from './pluginIcons';
import { computed } from 'vue';
import { SButton, SCard, SIcon, SSwitch, STag } from '@vean/ui';
import type { PluginEntry } from '../../services/pluginMarketplaceApi';
import { mountLabels, metaFor } from '../../modules/pluginCatalogMeta';
import { installChecks, pluginIssue, pluginSurfaces, runtimeStates } from '../../modules/pluginMarketplace';

const props = defineProps<{ plugin: PluginEntry; busy: boolean }>();
const emit = defineEmits<{
  toggle: [enabled: boolean];
  open: [view: 'doctor' | 'config'];
  workspace: [];
  copy: [command: string];
}>();
const surface = computed(() => pluginSurfaces[props.plugin.uiSurface]);
const missing = computed(() => installChecks(props.plugin));
const status = computed(() => {
  const issue = pluginIssue(props.plugin);
  if (issue) return issue;
  if (!props.plugin.enabled) return { label: '未启用', color: 'secondary' } as const;
  if (props.plugin.doctorStatus === 'warn' && (props.plugin.status === 'idle' || props.plugin.status === 'running')) {
    return { label: '体检警告', color: 'warning' } as const;
  }
  if (props.plugin.status === 'idle' || props.plugin.status === 'running') return { label: '运行就绪', color: 'success' } as const;
  return runtimeStates[props.plugin.status];
});
</script>

<template>
  <SCard :scrollable="false" class="marketplace-card" :data-surface="plugin.uiSurface">
    <div class="marketplace-card-heading">
      <span class="marketplace-icon"><SIcon :icon="pluginIcon(plugin.icon)" aria-hidden="true" /></span>
      <div class="marketplace-card-title">
        <h3>{{ plugin.name }}</h3>
        <div class="marketplace-tags">
          <STag v-if="metaFor(plugin.id)" size="sm">{{ mountLabels[metaFor(plugin.id)!.surface] }}</STag>
          <code class="marketplace-mode">{{ plugin.mode }}</code>
          <STag v-if="plugin.recommended" size="md" variant="soft" color="primary">本项目推荐</STag>
        </div>
      </div>
      <div class="marketplace-row marketplace-card-switch">
        <STag :color="status.color" variant="soft" size="md" class="marketplace-status" :title="plugin.conflictNotice || plugin.statusDetail"><i class="plugin-state-dot" />{{ status.label }}</STag>
        <SSwitch size="sm" :model-value="plugin.enabled" :disabled="busy" :aria-label="`启用 ${plugin.name}`"
          @update:model-value="value => emit('toggle', Boolean(value))" />
      </div>
    </div>
    <p>{{ plugin.description }}</p>
    <p v-if="plugin.conflictNotice">{{ plugin.conflictNotice }}</p>
    <SButton v-if="surface.actions !== 'details'" size="sm" variant="ghost" @click="emit('open', 'doctor')">插件详情</SButton>
    <div v-if="surface.actions === 'inline' && missing.length" class="marketplace-install-list">
      <div v-for="check in missing" :key="check.id" class="marketplace-command">
        <code :title="check.installCommand">{{ check.installCommand }}</code>
        <SButton size="sm" variant="outline" color="secondary" @click="emit('copy', check.installCommand!)">复制命令</SButton>
      </div>
    </div>
    <div v-else-if="surface.actions === 'details'" class="marketplace-actions">
      <SButton size="sm" variant="outline" color="secondary" :disabled="busy" @click="emit('open', 'doctor')">环境体检</SButton>
      <SButton size="sm" variant="outline" color="secondary" :disabled="busy" @click="emit('open', 'config')">配置</SButton>
    </div>
    <div v-else-if="plugin.uiSurface === 'workspace-page' && plugin.workspacePage" class="marketplace-actions">
      <SButton size="sm" variant="outline" color="secondary" :disabled="!plugin.enabled" @click="emit('workspace')">进入管理页</SButton>
    </div>
  </SCard>
</template>

<style scoped>.plugin-state-dot { display:inline-block; width:6px; height:6px; margin-inline-end:.3em; border-radius:50%; background:currentColor; }</style>

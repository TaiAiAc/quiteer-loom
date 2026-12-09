<script setup lang="ts">
import { pluginIcon } from './pluginIcons';
import { computed } from 'vue';
import { SButton, SCard, SIcon, SSwitch, STag } from '@vean/ui';
import type { PluginEntry } from '../../services/pluginMarketplaceApi';
import { installChecks, pluginSurfaces, runtimeStates } from '../../modules/pluginMarketplace';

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
  if (props.plugin.doctorStatus === 'fail' || props.plugin.doctor.some(check => check.status === 'missing') && (props.plugin.enabled || missing.value.length)) {
    return { label: '缺依赖', color: 'warning' } as const;
  }
  if (!props.plugin.enabled) return { label: '未启用', color: 'secondary' } as const;
  if (props.plugin.doctorStatus === 'warn' && (props.plugin.status === 'idle' || props.plugin.status === 'running')) {
    return { label: '体检警告', color: 'warning' } as const;
  }
  if (props.plugin.status === 'idle' || props.plugin.status === 'running') return { label: '正常', color: 'success' } as const;
  return runtimeStates[props.plugin.status];
});
</script>

<template>
  <SCard :scrollable="false" class="marketplace-card" :data-surface="plugin.uiSurface"
    :ui="{ content: 'marketplace-card-content' }">
    <div class="marketplace-card-heading">
      <span class="marketplace-icon"><SIcon :icon="pluginIcon(plugin.icon)" aria-hidden="true" /></span>
      <div class="marketplace-card-title">
        <h3>{{ plugin.name }}</h3>
        <div class="marketplace-tags">
          <STag size="md" variant="soft" color="secondary">{{ plugin.category }}</STag>
          <STag v-if="plugin.recommended" size="md" variant="soft" color="primary">本项目推荐</STag>
        </div>
      </div>
      <div class="marketplace-row marketplace-card-switch">
        <STag :color="status.color" variant="soft" size="md" class="marketplace-status" :title="plugin.statusDetail">{{ status.label }}</STag>
        <SSwitch size="sm" :model-value="plugin.enabled" :disabled="busy" :control-props="{ 'aria-label': `启用 ${plugin.name}` }"
          @update:model-value="value => emit('toggle', Boolean(value))" />
      </div>
    </div>
    <p class="marketplace-card-description">{{ plugin.description }}</p>
    <div v-if="surface.actions === 'inline' && missing.length" class="marketplace-install-list marketplace-card-footer">
      <div v-for="check in missing" :key="check.id" class="marketplace-command">
        <code :title="check.installCommand">{{ check.installCommand }}</code>
        <SButton size="sm" variant="outline" color="secondary" @click="emit('copy', check.installCommand!)">复制命令</SButton>
      </div>
    </div>
    <div v-else-if="surface.actions === 'inline'" class="marketplace-inline-mode marketplace-card-footer">
      <code class="marketplace-mode" :data-mode="plugin.mode">{{ plugin.mode }}</code>
      <span v-if="status.label !== '缺依赖'">零配置 · 开启即自动接入</span>
      <span v-else>缺少运行依赖</span>
    </div>
    <div v-else-if="surface.actions === 'details'" class="marketplace-actions marketplace-card-footer">
      <SButton size="sm" variant="ghost" color="secondary" :disabled="busy" @click="emit('open', 'doctor')">环境体检</SButton>
      <SButton size="sm" variant="outline" color="primary" class="marketplace-primary-action"
        :disabled="busy" @click="emit('open', 'config')">配置与详情</SButton>
    </div>
    <div v-else-if="plugin.uiSurface === 'workspace-page' && plugin.workspacePage" class="marketplace-actions marketplace-card-footer">
      <SButton size="sm" variant="outline" color="primary" class="marketplace-primary-action"
        :disabled="!plugin.enabled" @click="emit('workspace')">进入管理页</SButton>
    </div>
  </SCard>
</template>

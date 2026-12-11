<script setup lang="ts">
import type { QuiteerPluginManifest } from '@shadow/protocol';
import { pluginIcon } from './pluginIcons';
import { computed, onMounted, shallowRef, watch, nextTick, useTemplateRef } from 'vue';
import { SAlert, SButton, SCard, SDialog, SEmpty, SIcon, STag } from '@vean/ui';
import { discoverExternalPlugins } from '../../composables/useShadowBridge';
import { metaFor } from '../../modules/pluginCatalogMeta';
import type { PluginMarketplace } from '../../composables/usePluginMarketplace';
import type { MarketplaceOperation, PluginConfig, PluginDetails, PluginLog } from '../../services/pluginMarketplaceApi';
import type { ConfirmationRequest } from '../ConfirmActionDialog.vue';
import PluginDetailPage from './PluginDetailPage.vue';
import PluginMarketplaceView from './PluginMarketplaceView.vue';
import PluginOperations from './PluginOperations.vue';
import './pluginMarketplace.css';

const props = defineProps<{ marketplace: PluginMarketplace; runtime: boolean; detailId?: string }>();
const emit = defineEmits<{
  closed: []; workspace: [page: string];
  copy: [value: string, label: string];
  confirm: [request: ConfirmationRequest];
  notify: [message: string];
}>();

const { result, plugins, busy, error, run, refresh, needsProject } = props.marketplace;
const discovered = shallowRef<QuiteerPluginManifest[]>([]);
const discoveryError = shallowRef('');
const detailsTarget = shallowRef<{ id: string; view: 'doctor' | 'config' }>();
const detailsPlugin = computed(() => plugins.value.find(plugin => plugin.id === detailsTarget.value?.id));
const details = shallowRef<PluginDetails>();
const logTarget = shallowRef<{ name: string; rows?: PluginLog[] }>();
const mainArea = useTemplateRef<HTMLElement>('mainArea');
let detailTrigger: HTMLElement | undefined;

async function discover() {
  discoveryError.value = '';
  try {
    discovered.value = await discoverExternalPlugins();
  } catch {
    discoveryError.value = '无法读取本地插件清单。';
  }
}

async function refreshView() {
  if (!props.runtime) void discover();
  await refresh();
}

async function runAndNotify(operation: MarketplaceOperation, message: string) {
  const response = await run(operation);
  if (response && !response.warning) emit('notify', response.source === 'mock' ? `演示 · ${message}` : message);
  return response;
}

function setEnabled(id: string, enabled: boolean) {
  const target = plugins.value.find(plugin => plugin.id === id);
  const blockers = plugins.value.filter(plugin => plugin.enabled &&
    (target?.conflictsWith?.includes(plugin.id) || plugin.conflictsWith?.includes(id)));
  if (enabled && blockers.length) {
    emit('confirm', {
      title: '切换互斥插件？',
      message: '启用 ' + id + ' 将停用 ' + blockers.map(plugin => plugin.id).join('、'),
      confirmLabel: '确认切换', danger: true,
      onConfirm: async () => { await runAndNotify({ action: 'set-enabled', pluginId: id, enabled, switchConflicts: true }, '插件已切换'); },
    });
    return;
  }
  return runAndNotify({ action: 'set-enabled', pluginId: id, enabled }, enabled ? '插件已启用' : '插件已停用');
}

async function loadDetails(target = detailsTarget.value) {
  if (!target) return;
  const response = await run({ action: 'details', pluginId: target.id });
  if (detailsTarget.value === target && response) details.value = response.details;
}

async function openDetails(id: string, initialView: 'doctor' | 'config') {
  const target = { id, view: initialView };
  detailTrigger = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
  details.value = undefined;
  detailsTarget.value = target;
  await loadDetails(target);
  if (detailsTarget.value === target && detailsPlugin.value?.status !== 'circuit_open') await run({ action: 'doctor', pluginId: id });
}

function closeDetails() {
  emit('closed');
  detailsTarget.value = undefined;
  details.value = undefined;
  const trigger = detailTrigger;
  detailTrigger = undefined;
  void nextTick(() => {
    if (trigger?.isConnected) trigger.focus();
    else mainArea.value?.querySelector<HTMLElement>('h1')?.focus();
  });
}

async function updateDetails(operation: MarketplaceOperation, message: string) {
  const target = detailsTarget.value;
  if (!target) return;
  const response = await runAndNotify(operation, message);
  if (response && detailsTarget.value === target) {
    // Sync refreshes status without overwriting an unsaved configuration draft.
    if (operation.action === 'sync-ai-tools' && response.details && details.value) {
      details.value = { ...details.value, aiTools: response.details.aiTools };
    } else if (operation.action === 'save-config') {
      details.value = response.details;
    }
  }
}

function saveConfig(config: PluginConfig) {
  const plugin = detailsPlugin.value;
  if (plugin) void updateDetails({ action: 'save-config', pluginId: plugin.id, config }, '已保存插件配置');
}

function syncTools() {
  const plugin = detailsPlugin.value;
  if (plugin) void updateDetails({ action: 'sync-ai-tools', pluginId: plugin.id }, '已同步 AI 工具配置');
}

function clearCache() {
  const target = detailsTarget.value;
  const plugin = detailsPlugin.value;
  if (!target || !plugin) return;
  emit('confirm', {
    title: `清理 ${plugin.name} 的外部缓存？`,
    message: '当前项目的该插件缓存将被删除，下次运行时可重新生成。',
    confirmLabel: '清理缓存',
    danger: true,
    onConfirm: async () => {
      if (detailsTarget.value !== target) return;
      await runAndNotify({ action: 'clear-cache', pluginId: target.id }, '外部缓存已清理');
    },
  });
}

async function openLogs(id: string) {
  const plugin = plugins.value.find(entry => entry.id === id);
  if (!plugin) return;
  const response = await run({ action: 'logs', pluginId: id });
  if (response) logTarget.value = { name: plugin.name, rows: response.logs };
}

watch([() => props.detailId, () => Boolean(result.value)], ([id, ready]) => {
  if (id && ready) void openDetails(id, 'doctor');
}, { immediate: true });
onMounted(() => {
  if (!result.value && !busy.value) void refresh();
  if (!props.runtime) void discover();
});
watch(() => result.value?.source, (source, previous) => {
  if (source === previous) return;
  closeDetails();
  logTarget.value = undefined;
});
</script>

<template>
  <section ref="mainArea" class="page-content marketplace-page" :aria-label="runtime ? '运行态' : '插件中心'" :aria-busy="busy">
    <header v-if="!detailsPlugin" class="loom-page-heading marketplace-top">
      <div class="marketplace-top-title">
        <h1 tabindex="-1">{{ runtime ? '运行时监控' : '插件市场' }} <small v-if="!runtime && result">({{ plugins.length }})</small></h1>
        <STag v-if="result?.source === 'mock'" color="warning" variant="soft" size="md" title="操作仅作用于当前会话的演示状态">演示数据</STag>
      </div>
      <div class="marketplace-actions">
        <SButton v-if="!runtime" size="sm" color="primary" :disabled="busy || !plugins.length" @click="runAndNotify({ action: 'doctor' }, '全部插件体检完成')">
          <SIcon :icon="pluginIcon('lucide:activity')" aria-hidden="true" /> 全部体检
        </SButton>
        <SButton size="sm" variant="outline" color="primary" :disabled="busy || needsProject" @click="refreshView">
          <SIcon :icon="pluginIcon('lucide:refresh-cw')" aria-hidden="true" /> {{ runtime ? '刷新状态' : '刷新插件' }}
        </SButton>
      </div>
    </header>

    <div v-for="plugin in plugins.filter(p => !detailsPlugin && !runtime && p.status === 'circuit_open')" :key="plugin.id" role="alert">
      <strong>{{ plugin.name }} · 已熔断</strong>
      <SButton size="sm" :disabled="busy" @click="openLogs(plugin.id)">查看日志</SButton>
      <SButton size="sm" :disabled="busy" @click="runAndNotify({ action: 'recover', pluginId: plugin.id }, '插件已重新探测')">一键恢复</SButton>
      <SButton size="sm" :disabled="busy" @click="setEnabled(plugin.id, false)">禁用</SButton>
    </div>
    <SAlert v-if="error && !detailsPlugin" title="插件中心操作失败" color="destructive" :description="error" role="alert" />
    <p v-if="busy && !result" role="status">正在读取插件目录…</p>
    <SEmpty v-else-if="needsProject" description="请先选择工作区，再管理插件。" />
    <template v-if="result && !detailsPlugin">
      <template v-if="!runtime">
        <PluginMarketplaceView :snapshot="result.snapshot" :busy="busy" @apply="marketplace.applyPreset" @toggle="setEnabled" @open="openDetails"
          @workspace="page => emit('workspace', page)" @copy="value => emit('copy', value, '安装命令')" />
        <SAlert v-if="discoveryError" color="warning" :title="discoveryError" />
        <SCard v-if="discovered.length" :scrollable="false" class="marketplace-discovered">
          <details>
            <summary><h2>已发现插件 ({{ discovered.length }})</h2></summary>
            <ul>
              <li v-for="plugin in discovered" :key="plugin.id">
                <div class="marketplace-row"><strong>{{ plugin.name }}</strong><STag size="md" variant="soft" color="secondary">v{{ plugin.version }}</STag></div>
                <p>{{ plugin.description }}</p>
              </li>
            </ul>
          </details>
        </SCard>
      </template>
      <PluginOperations v-else :snapshot="result.snapshot" :busy="busy" @logs="openLogs"
        @action="(pluginId, action) => runAndNotify({ action, pluginId }, action === 'recover' ? '插件熔断已解除' : '插件已重启')" />
    </template>

    <PluginDetailPage v-if="detailsPlugin && detailsTarget" :key="detailsPlugin.id" :sentry="marketplace.sentry" :plugin="detailsPlugin" :details="details"
      :pinned="marketplace.pins.value.includes(metaFor(detailsPlugin.id)?.page ?? '')"
      @pin="marketplace.arrange(metaFor(detailsPlugin!.id)!.page!, 'pin')" @workspace="emit('workspace', metaFor(detailsPlugin!.id)!.page!)"
      @recover="id => runAndNotify({ action: 'recover', pluginId: id }, '插件已重新探测')" @logs="openLogs(detailsPlugin!.id)" @restart="runAndNotify({action:'restart', pluginId:detailsPlugin!.id}, '插件已重启')"
      :busy="busy" :error="error" @close="closeDetails"
      @toggle="enabled => setEnabled(detailsPlugin!.id, enabled)"
      @doctor="runAndNotify({ action: 'doctor', pluginId: detailsPlugin.id }, '环境体检完成')"
      @save="saveConfig" @sync="syncTools" @clear="clearCache" @retry="() => loadDetails()"
      @copy="(value, label) => emit('copy', value, label)" />

    <SDialog :open="Boolean(logTarget)" :title="logTarget ? `${logTarget.name} · 运行日志` : undefined"
      class="marketplace-log-viewer" @update:open="open => { if (!open) logTarget = undefined; }">
      <template #close="{ close }">
        <SButton type="button" variant="ghost" color="secondary" size="sm" aria-label="关闭运行日志" @click="close">
          <SIcon :icon="pluginIcon('lucide:x')" />
        </SButton>
      </template>
      <ul v-if="logTarget?.rows?.length" class="marketplace-logs" tabindex="0" aria-label="插件运行日志">
        <li v-for="row in logTarget.rows" :key="row.id">
          <time :datetime="row.timestamp">{{ new Date(row.timestamp).toLocaleString('zh-CN') }}</time>
          <STag size="md" variant="soft" :color="row.level === 'error' ? 'destructive' : row.level === 'warning' ? 'warning' : 'secondary'">{{ row.level }}</STag>
          <span><code v-if="row.code">{{ row.code }} </code>{{ row.message }}</span>
        </li>
      </ul>
      <SEmpty v-else description="暂无运行日志。" />
    </SDialog>
  </section>
</template>

<script setup lang="ts">
import type { QuiteerPluginManifest } from '@shadow/protocol';
import { pluginIcon } from './pluginIcons';
import { computed, onMounted, onUnmounted, shallowRef, watch } from 'vue';
import { SAlert, SButton, SCard, SDialog, SEmpty, SIcon, SSegment, STag } from '@vean/ui';
import { discoverExternalPlugins } from '../../composables/useShadowBridge';
import type { PluginMarketplace } from '../../composables/usePluginMarketplace';
import type { MarketplaceOperation, PluginConfig, PluginDetails, PluginLog, WorkspacePage } from '../../services/pluginMarketplaceApi';
import type { ConfirmationRequest } from '../ConfirmActionDialog.vue';
import PluginDetailsDrawer from './PluginDetailsDrawer.vue';
import PluginMarketplaceView from './PluginMarketplaceView.vue';
import PluginOperations from './PluginOperations.vue';
import './pluginMarketplace.css';

const props = defineProps<{ marketplace: PluginMarketplace }>();
const emit = defineEmits<{
  workspace: [page: WorkspacePage];
  copy: [value: string, label: string];
  confirm: [request: ConfirmationRequest];
  notify: [message: string];
}>();

const { result, plugins, busy, error, run, refresh, poll, needsProject } = props.marketplace;
const view = shallowRef('market');
const views = [
  { value: 'market', label: '插件市场' },
  { value: 'operations', label: '运转总控台' },
];
const discovered = shallowRef<QuiteerPluginManifest[]>([]);
const discoveryError = shallowRef('');
const detailsTarget = shallowRef<{ id: string; view: 'doctor' | 'config' }>();
const detailsPlugin = computed(() => plugins.value.find(plugin => plugin.id === detailsTarget.value?.id && plugin.uiSurface === 'drawer'));
const details = shallowRef<PluginDetails>();
const doctorPending = shallowRef(false);
const checked = new Set<string>();
const logTarget = shallowRef<{ name: string; rows?: PluginLog[] }>();
const activeView = computed(() => view.value === 'market' ? '刷新插件' : '刷新状态');

async function discover() {
  discoveryError.value = '';
  try {
    discovered.value = await discoverExternalPlugins();
  } catch {
    discoveryError.value = '无法读取本地插件清单。';
  }
}

async function refreshView() {
  if (view.value === 'market') void discover();
  await refresh();
}

async function runAndNotify(operation: MarketplaceOperation, message: string) {
  const response = await run(operation);
  if (response && !response.warning) emit('notify', response.source === 'mock' ? `演示 · ${message}` : message);
  return response;
}

function setEnabled(id: string, enabled: boolean) {
  return runAndNotify({ action: 'set-enabled', pluginId: id, enabled }, enabled ? '插件已启用' : '插件已停用');
}

async function loadDetails(target = detailsTarget.value) {
  if (!target) return;
  const response = await run({ action: 'details', pluginId: target.id });
  if (detailsTarget.value === target && response) details.value = response.details;
}

async function openDetails(id: string, initialView: 'doctor' | 'config') {
  const plugin = plugins.value.find(entry => entry.id === id);
  if (!plugin) return;
  const target = { id, view: initialView };
  detailsTarget.value = target;
  details.value = undefined;
  doctorPending.value = initialView === 'doctor' || (!plugin.doctor.length && !checked.has(id));
  await loadDetails(target);
  if (detailsTarget.value === target && doctorPending.value) await checkDetails(target);
}

async function checkDetails(target = detailsTarget.value, notify = false) {
  if (!target) return;
  doctorPending.value = true;
  try {
    const operation = { action: 'doctor', pluginId: target.id } as const;
    const response = notify ? await runAndNotify(operation, '环境体检完成') : await run(operation);
    if (detailsTarget.value === target && response && !response.warning) checked.add(target.id);
  } finally {
    if (detailsTarget.value === target) doctorPending.value = false;
  }
}

function closeDetails() {
  detailsTarget.value = undefined;
  details.value = undefined;
  doctorPending.value = false;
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

let timer: number | undefined;
onMounted(() => {
  if (!result.value && !busy.value) void refresh();
  void discover();
  timer = window.setInterval(() => {
    if (view.value === 'operations' && !logTarget.value && document.visibilityState === 'visible') void poll();
  }, 5000);
});
onUnmounted(() => window.clearInterval(timer));
watch(() => result.value?.source, (source, previous) => {
  if (source === previous) return;
  checked.clear();
  closeDetails();
  logTarget.value = undefined;
});
</script>

<template>
  <section class="page-content marketplace-page" aria-label="插件中心" :aria-busy="busy">
    <header class="marketplace-top">
      <div class="marketplace-top-title">
        <SSegment v-model="view" :items="views" size="sm" aria-label="插件中心视图" />
        <STag v-if="result?.source === 'mock'" color="warning" variant="soft" size="md" title="操作仅作用于当前会话的演示状态">演示数据</STag>
      </div>
      <div class="marketplace-actions">
        <SButton size="sm" variant="outline" color="secondary" :disabled="busy || !plugins.length" @click="runAndNotify({ action: 'doctor' }, '全部插件体检完成')">
          <SIcon :icon="pluginIcon('lucide:activity')" aria-hidden="true" /> 全部体检
        </SButton>
        <SButton size="sm" variant="outline" color="primary" :disabled="busy || needsProject" @click="refreshView">
          <SIcon :icon="pluginIcon('lucide:refresh-cw')" aria-hidden="true" /> {{ activeView }}
        </SButton>
      </div>
    </header>

    <SAlert v-if="error && !detailsPlugin" title="插件中心操作失败" color="destructive" :description="error" role="alert" />
    <p v-if="busy && !result" role="status">正在读取插件目录…</p>
    <SEmpty v-else-if="needsProject" description="请先选择工作区，再管理插件。" />
    <template v-if="result">
      <template v-if="view === 'market'">
        <PluginMarketplaceView :snapshot="result.snapshot" :busy="busy" @toggle="setEnabled" @open="openDetails"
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

    <PluginDetailsDrawer v-if="detailsPlugin && detailsTarget" :key="detailsPlugin.id" :plugin="detailsPlugin" :details="details"
      :busy="busy" :doctor-pending="doctorPending" :error="error" :initial-view="detailsTarget.view" @close="closeDetails"
      @toggle="enabled => setEnabled(detailsPlugin!.id, enabled)"
      @doctor="checkDetails(detailsTarget, true)"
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

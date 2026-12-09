<script setup lang="ts">
import { pluginIcon } from './pluginIcons';
import { computed, shallowRef } from 'vue';
import { SButton, SCard, SEmpty, SIcon, SInput, SSelect, STag } from '@vean/ui';
import type { MarketplaceSnapshot, PluginEntry, RuntimeStatus } from '../../services/pluginMarketplaceApi';
import { formatBytes, runtimeAction, runtimeStates } from '../../modules/pluginMarketplace';

const props = defineProps<{ snapshot: MarketplaceSnapshot; busy: boolean }>();
const emit = defineEmits<{
  logs: [id: string];
  action: [id: string, action: 'restart' | 'recover'];
}>();

const search = shallowRef('');
const status = shallowRef('all');
const mode = shallowRef('all');
const kpis = computed(() => props.snapshot.kpis);
const enabled = computed(() => props.snapshot.plugins.filter(plugin => plugin.enabled));
const healthy = computed(() => enabled.value.filter(plugin => plugin.status === 'running' || plugin.status === 'idle').length);
const cacheTotal = computed(() => props.snapshot.plugins.reduce((total, plugin) => total + plugin.cacheBytes, 0));
const cards = computed(() => [
  { label: '已启用插件', value: kpis.value ? kpis.value.total - kpis.value.disabled : enabled.value.length, note: `目录内共 ${kpis.value?.total ?? props.snapshot.plugins.length} 个插件`, icon: 'lucide:plug', tone: 'neutral' },
  { label: '健康运行', value: kpis.value ? kpis.value.idle + kpis.value.running : healthy.value, note: '运行中及空闲', icon: 'lucide:circle-check', tone: 'success' },
  { label: '异常 / 熔断', value: kpis.value ? kpis.value.degraded + kpis.value.circuit_open : enabled.value.length - healthy.value, note: '降级及已熔断', icon: 'lucide:triangle-alert', tone: 'warning' },
  { label: '外部缓存总占用', value: formatBytes(kpis.value?.cacheBytes ?? cacheTotal.value), note: '全部插件', icon: 'lucide:database', tone: 'neutral' },
]);
const statusOptions = [{ label: '全部状态', value: 'all' }, ...Object.entries(runtimeStates).map(([value, info]) => ({ label: info.label, value }))];
const modeOptions = [
  { label: '全部模式', value: 'all' },
  ...['in-process', 'external-cli', 'mcp-bridge', 'daemon-sidecar'].map(value => ({ label: value, value })),
];
const statusOrder: RuntimeStatus[] = ['circuit-open', 'degraded', 'running', 'idle', 'disabled'];
const currentStatus = (plugin: PluginEntry) => plugin.enabled ? plugin.status : 'disabled';
const rows = computed(() => {
  const term = search.value.trim().toLowerCase();
  const matches = props.snapshot.plugins.filter(plugin =>
    (mode.value === 'all' || plugin.mode === mode.value) && plugin.name.toLowerCase().includes(term),
  );
  return statusOrder.filter(state => status.value === 'all' || status.value === state).flatMap(state =>
    matches.filter(plugin => currentStatus(plugin) === state)
      .map(plugin => ({ plugin, state: runtimeStates[state], status: state, action: runtimeAction(plugin) })),
  );
});
const latestCall = computed(() => props.snapshot.calls[0]);
const time = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
function formatTime(timestamp: string) {
  const date = new Date(timestamp);
  return Number.isNaN(date.getTime()) ? timestamp : time.format(date);
}
function duration(ms: number | null) {
  return ms === null ? '—' : `${ms} ms`;
}
</script>

<template>
  <div class="marketplace-operations-status">
    <div v-if="snapshot.isolationProtected !== undefined" class="marketplace-isolation"
      :data-protected="snapshot.isolationProtected">
      <SIcon :icon="pluginIcon(snapshot.isolationProtected ? 'lucide:shield-check' : 'lucide:triangle-alert')" aria-hidden="true" />
      <strong>{{ snapshot.isolationProtected ? '核心内核隔离保护中' : '核心内核隔离状态待确认' }}</strong>
      <small v-if="snapshot.isolationProtected">单插件异常自动熔断</small>
    </div>
    <div class="marketplace-latest-call">
      <span>最近调用</span>
      <template v-if="latestCall">
        <time :datetime="latestCall.timestamp">{{ formatTime(latestCall.timestamp) }}</time>
        <code :title="latestCall.tool">{{ latestCall.tool }}</code>
        <STag size="sm" :color="latestCall.status === 'success' ? 'success' : 'destructive'" variant="soft">
          {{ latestCall.status === 'success' ? '成功' : latestCall.status === 'blocked' ? '已拦截' : '失败' }}
        </STag>
      </template>
      <small v-else>暂无记录</small>
    </div>
  </div>

  <div class="marketplace-kpis">
    <SCard v-for="card in cards" :key="card.label" :scrollable="false" class="marketplace-kpi"
      :ui="{ content: 'marketplace-kpi-content' }">
      <div class="marketplace-section-heading">
        <h3>{{ card.label }}</h3>
        <span class="marketplace-icon" :data-tone="card.tone"><SIcon :icon="pluginIcon(card.icon)" aria-hidden="true" /></span>
      </div>
      <div class="marketplace-kpi-value">{{ card.value }}</div>
      <small>{{ card.note }}</small>
    </SCard>
  </div>

  <SCard :scrollable="false" class="marketplace-runtime">
    <template #header>
      <div class="marketplace-section-heading marketplace-runtime-header">
        <div class="marketplace-row">
          <h2>插件运行态监控</h2>
          <STag size="md" color="secondary" variant="soft">已启用 {{ enabled.length }} 个</STag>
        </div>
        <div class="marketplace-row marketplace-runtime-filters">
          <SInput v-model="search" size="sm" class="marketplace-runtime-search" clearable placeholder="搜索插件…"
            :control-props="{ 'aria-label': '筛选运行中的插件' }" />
          <SSelect class="marketplace-runtime-select" :model-value="status" :items="statusOptions" :trigger-props="{ 'aria-label': '筛选运行状态' }" size="sm"
            @update:model-value="status = String($event ?? 'all')" />
          <SSelect class="marketplace-runtime-select" :model-value="mode" :items="modeOptions" :trigger-props="{ 'aria-label': '筛选运行模式' }" size="sm"
            @update:model-value="mode = String($event ?? 'all')" />
        </div>
      </div>
    </template>
    <SEmpty v-if="!rows.length" size="sm" description="当前条件下没有匹配的运行记录。" />
    <div v-else class="marketplace-table-scroll" role="region" aria-label="滚动查看插件运行状态" tabindex="0">
      <table aria-label="插件运行状态">
        <thead>
          <tr>
            <th scope="col">插件名称</th><th scope="col">运行模式</th><th scope="col">当前状态</th>
            <th scope="col">最近 / P50 耗时</th><th scope="col">缓存占用</th><th scope="col">操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="{ plugin, state, status: rowStatus, action } in rows" :key="plugin.id">
            <th scope="row">{{ plugin.name }}</th>
            <td><code class="marketplace-mode" :data-mode="plugin.mode">{{ plugin.mode }}</code></td>
            <td><STag :color="state.color" size="sm" variant="soft" class="marketplace-status marketplace-runtime-status"
              :data-status="rowStatus" :title="plugin.statusDetail">{{ state.label }}</STag></td>
            <td class="marketplace-numeric">{{ duration(plugin.latestMs) }} / {{ duration(plugin.p50Ms) }}</td>
            <td class="marketplace-numeric">{{ formatBytes(plugin.cacheBytes) }}</td>
            <td>
              <div class="marketplace-actions">
                <SButton variant="ghost" color="secondary" size="sm" :disabled="busy" :aria-label="`${plugin.name} 日志`" @click="emit('logs', plugin.id)">日志</SButton>
                <SButton v-if="action" variant="outline" :color="action.action === 'recover' ? 'warning' : 'secondary'"
                  :disabled="busy" size="sm" @click="emit('action', plugin.id, action.action)">{{ action.label }}</SButton>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </SCard>

  <SCard :scrollable="false" class="marketplace-call-panel">
    <h2>最近 AI 工具调用流</h2>
    <SEmpty v-if="!snapshot.calls.length" size="sm" description="暂无 MCP 或 CLI 调用记录。" />
    <div v-else class="marketplace-call-scroll" role="region" tabindex="0" aria-label="最近 AI 工具调用">
      <table class="marketplace-calls">
        <thead>
          <tr><th scope="col">时间</th><th scope="col">调用方</th><th scope="col">插件</th><th scope="col">工具</th><th scope="col">耗时</th><th scope="col">状态</th></tr>
        </thead>
        <tbody>
          <tr v-for="call in snapshot.calls" :key="call.id" :title="call.summary">
            <td><time :datetime="call.timestamp">{{ formatTime(call.timestamp) }}</time></td>
            <td><STag size="md" color="secondary" variant="soft">{{ call.caller }}</STag></td>
            <td>{{ call.pluginName }}</td>
            <td><code>{{ call.tool }}</code></td>
            <td>{{ duration(call.durationMs) }}</td>
            <td><STag size="md" :color="call.status === 'success' ? 'success' : 'destructive'" variant="soft">{{ call.status === 'success' ? '成功' : call.status === 'blocked' ? '已拦截' : '失败' }}</STag></td>
          </tr>
        </tbody>
      </table>
    </div>
  </SCard>
</template>

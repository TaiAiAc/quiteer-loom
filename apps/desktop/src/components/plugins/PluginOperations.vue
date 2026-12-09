<script setup lang="ts">
import { pluginIcon } from './pluginIcons';
import { computed, shallowRef } from 'vue';
import { SAlert, SButton, SCard, SEmpty, SIcon, SInput, SSelect, STag } from '@vean/ui';
import type { MarketplaceSnapshot } from '../../services/pluginMarketplaceApi';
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
const rows = computed(() => props.snapshot.plugins.filter(plugin =>
  (status.value === 'all' || plugin.status === status.value)
  && (mode.value === 'all' || plugin.mode === mode.value)
  && plugin.name.toLowerCase().includes(search.value.trim().toLowerCase()),
).map(plugin => ({ plugin, state: runtimeStates[plugin.status], action: runtimeAction(plugin) })));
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
  <div class="marketplace-kpis">
    <SCard v-for="card in cards" :key="card.label" :scrollable="false" class="marketplace-kpi">
      <div class="marketplace-row">
        <span class="marketplace-icon" :data-tone="card.tone"><SIcon :icon="pluginIcon(card.icon)" aria-hidden="true" /></span>
        <div><h3>{{ card.label }}</h3><small>{{ card.note }}</small></div>
      </div>
      <div class="marketplace-kpi-value">{{ card.value }}</div>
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
    <div v-else class="marketplace-table-scroll">
      <table aria-label="插件运行状态">
        <thead>
          <tr>
            <th scope="col">插件名称</th><th scope="col">运行模式</th><th scope="col">当前状态</th>
            <th scope="col">最近 / P50 耗时</th><th scope="col">缓存占用</th><th scope="col">操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="{ plugin, state, action } in rows" :key="plugin.id">
            <th scope="row">{{ plugin.name }}</th>
            <td><STag color="secondary" size="md" variant="soft">{{ plugin.mode }}</STag></td>
            <td><STag :color="state.color" size="md" variant="soft" class="marketplace-status" :title="plugin.statusDetail">{{ state.label }}</STag></td>
            <td class="marketplace-numeric">{{ duration(plugin.latestMs) }} / {{ duration(plugin.p50Ms) }}</td>
            <td class="marketplace-numeric">{{ formatBytes(plugin.cacheBytes) }}</td>
            <td>
              <div class="marketplace-actions">
                <SButton variant="outline" color="secondary" size="sm" :disabled="busy" :aria-label="`${plugin.name} 日志`" @click="emit('logs', plugin.id)">日志</SButton>
                <SButton v-if="action" variant="outline" color="secondary" size="sm" :disabled="busy" @click="emit('action', plugin.id, action.action)">{{ action.label }}</SButton>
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
    <div v-else class="marketplace-call-scroll" tabindex="0" aria-label="最近 AI 工具调用">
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
  <SAlert v-if="snapshot.isolationProtected !== undefined" class="marketplace-isolation" :data-protected="snapshot.isolationProtected"
    size="sm" :color="snapshot.isolationProtected ? 'success' : 'warning'"
    :icon="pluginIcon(snapshot.isolationProtected ? 'lucide:shield-check' : 'lucide:triangle-alert')"
    :title="snapshot.isolationProtected ? '核心内核隔离保护中' : '核心内核隔离状态待确认'"
    :description="snapshot.isolationProtected ? '单插件异常自动熔断，主程序与其他插件可继续运行。' : undefined" />
</template>

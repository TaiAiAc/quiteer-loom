<script setup lang="ts">
import { pluginIcon } from './pluginIcons';
import { computed, shallowRef, useTemplateRef, watch } from 'vue';
import { SAlert, SButton, SCard, SEmpty, SInput, SSelect, STag } from '@vean/ui';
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
const sort = shallowRef<'name' | 'latency'>('name');
const callFilter = shallowRef('');
const callStatus = shallowRef('all');
const autoScroll = shallowRef(true);
const ignoredCalls = shallowRef<string[]>([]);
const callStream = useTemplateRef<HTMLElement>('callStream');
const callStatuses = [
  { label: '全部级别', value: 'all' }, { label: '成功', value: 'success' },
  { label: '失败', value: 'failure' }, { label: '已拦截', value: 'blocked' },
];
const calls = computed(() => {
  const term = callFilter.value.trim().toLowerCase();
  return props.snapshot.calls.filter(call => !ignoredCalls.value.includes(call.id)
    && (callStatus.value === 'all' || callStatus.value === call.status)
    && [call.caller, call.pluginName, call.tool, call.summary ?? ''].some(value => value.toLowerCase().includes(term)));
});
watch(calls, () => {
  if (autoScroll.value && callStream.value) callStream.value.scrollTop = 0;
}, { flush: 'post' });

function downloadCalls() {
  const url = URL.createObjectURL(new Blob([calls.value.map(row => JSON.stringify(row)).join('\n')], { type: 'application/x-ndjson' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'quiteer-loom-ai-calls.ndjson';
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
const kpis = computed(() => props.snapshot.kpis);
const enabled = computed(() => props.snapshot.plugins.filter(plugin => plugin.enabled));
const healthy = computed(() => enabled.value.filter(plugin => plugin.status === 'running' || plugin.status === 'idle').length);
const cacheTotal = computed(() => props.snapshot.plugins.reduce((total, plugin) => total + plugin.cacheBytes, 0));
const counts = computed(() => {
  const total = kpis.value?.total ?? props.snapshot.plugins.length;
  const active = kpis.value ? total - kpis.value.disabled : enabled.value.length;
  const ready = kpis.value ? kpis.value.idle + kpis.value.running : healthy.value;
  const isolated = kpis.value?.circuit_open ?? enabled.value.filter(plugin => plugin.status === 'circuit-open').length;
  return { total, active, ready, isolated, bytes: kpis.value?.cacheBytes ?? cacheTotal.value };
});
const cards = computed(() => {
  const { total, active, ready, isolated, bytes } = counts.value;
  return [
    { label: '已启用插件', value: active + ' / ' + total, note: '已启用 / 目录总数', sample: active, tone: 'success' },
    { label: '健康率', value: active ? Math.round(ready / active * 100) + '%' : '—', note: '运行中及空闲 / 已启用', sample: active ? ready / active : null, tone: 'success' },
    { label: '熔断隔离', value: isolated, note: '当前已熔断插件', sample: isolated, tone: 'neutral' },
    { label: '影子缓存', value: formatBytes(bytes), note: '插件外置缓存占用', sample: bytes, tone: 'cache' },
  ];
});
const samples = shallowRef<(number | null)[][]>([]);
watch(() => props.snapshot, () => {
  samples.value = [...samples.value.slice(-23), cards.value.map(card => card.sample)];
}, { immediate: true });

function sparkline(index: number) {
  const values = samples.value.map(sample => sample[index]);
  if (values.length < 2 || values.some(value => value === null)) return '';
  const numeric = values as number[];
  const min = Math.min(...numeric);
  const max = Math.max(...numeric);
  return numeric.map((value, i) => (100 * i / (numeric.length - 1)) + ',' + (max === min ? 14 : 24 - 20 * (value - min) / (max - min))).join(' ');
}
const statusOptions = [{ label: '全部状态', value: 'all' }, ...Object.entries(runtimeStates).map(([value, info]) => ({ label: info.label, value }))];
const modeOptions = [
  { label: '全部模式', value: 'all' },
  ...['in-process', 'external-cli', 'mcp-bridge', 'daemon-sidecar'].map(value => ({ label: value, value })),
];
const rows = computed(() => props.snapshot.plugins.filter(plugin =>
  (status.value === 'all' || plugin.status === status.value)
  && (mode.value === 'all' || plugin.mode === mode.value)
  && [plugin.name, plugin.id].some(value => value.toLowerCase().includes(search.value.trim().toLowerCase())),
).sort((a, b) => Number(b.enabled) - Number(a.enabled)
  || (sort.value === 'latency' ? (a.latestMs ?? Number.MAX_VALUE) - (b.latestMs ?? Number.MAX_VALUE) : a.name.localeCompare(b.name, 'zh-CN'))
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
  <dl class="loom-metrics marketplace-kpis" aria-label="插件运行指标">
    <div v-for="(card, index) in cards" :key="card.label">
      <dt>{{ card.label }}</dt>
      <dd>{{ card.value }}</dd>
      <small>{{ card.note }}</small>
      <svg v-if="sparkline(index)" class="marketplace-spark" :data-tone="card.tone" viewBox="0 0 100 28" preserveAspectRatio="none"
        role="img" :aria-label="card.label + '本次查看期间的变化'">
        <polyline :points="sparkline(index)" fill="none" stroke="currentColor" stroke-width="1.5" vector-effect="non-scaling-stroke" />
      </svg>
      <small v-else class="marketplace-spark-empty">等待趋势采样</small>
    </div>
  </dl>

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
          <SSelect class="marketplace-runtime-select" :model-value="sort" size="sm" :trigger-props="{ 'aria-label': '运行时排序' }"
            :items="[{ value: 'name', label: '按名称' }, { value: 'latency', label: '按延迟' }]"
            @update:model-value="sort = $event ?? 'name'" />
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
            <th scope="row">{{ plugin.name }} <code>{{ plugin.id }}</code></th>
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
    <template #header>
      <div class="panel-heading">
        <h2>实时 AI 工具调用流</h2>
        <div class="inline-group">
          <SInput v-model="callFilter" size="sm" placeholder="筛选调用…" :control-props="{ 'aria-label': '搜索工具调用' }" />
          <SSelect :items="callStatuses" :model-value="callStatus" size="sm" :trigger-props="{ 'aria-label': '筛选调用级别' }"
            @update:model-value="callStatus = String($event ?? 'all')" />
          <SButton size="sm" variant="outline" :aria-pressed="autoScroll" @click="autoScroll = !autoScroll">自动滚动</SButton>
          <SButton size="sm" variant="outline" :disabled="!snapshot.calls.length" @click="ignoredCalls = snapshot.calls.map(call => call.id)">清空视图</SButton>
          <SButton size="sm" variant="outline" :disabled="!calls.length" @click="downloadCalls">下载</SButton>
        </div>
      </div>
    </template>
    <SEmpty v-if="!calls.length" size="sm" :description="snapshot.calls.length ? '当前视图无匹配调用' : '暂无 MCP 或 CLI 调用记录'" />
    <div v-else ref="callStream" class="marketplace-call-scroll" tabindex="0" aria-label="最近 AI 工具调用">
      <table class="marketplace-calls">
        <thead>
          <tr><th scope="col">时间</th><th scope="col">调用方</th><th scope="col">插件</th><th scope="col">工具</th><th scope="col">耗时</th><th scope="col">状态</th></tr>
        </thead>
        <tbody>
          <tr v-for="call in calls" :key="call.id" :title="call.summary">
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

<script setup lang="ts">
import { computed, ref } from 'vue';
import { SAlert, SButton, SCard, SEmpty, SIcon, SInput, SSelect, STag } from '@vean/ui';
import type { ConvergencePoint, DaemonHealthResult, GetDiagnosticsResult } from '@shadow/protocol';
import type { PreflightReport } from '../composables/useShadowBridge';
import DiagnosticTrend from './DiagnosticTrend.vue';
import { pluginIcon } from './plugins/pluginIcons';

const props = defineProps<{
  result: GetDiagnosticsResult | null;
  health: DaemonHealthResult | null;
  history: ConvergencePoint[];
  preflight: PreflightReport | null;
  notice: string;
  error: string | null;
  project: string;
  scanning: boolean;
  loading: boolean;
}>();
const emit = defineEmits<{ connect: []; scan: []; stop: []; copy: [value: string, label: string] }>();
const engine = ref('all');
const errorsOnly = ref(false);
const query = ref('');
const engines = [{ value: 'all', label: '全部引擎' }, { value: 'ts', label: 'TypeScript' }, { value: 'oxlint', label: 'Oxlint' }];
const filtered = computed(() => {
  const term = query.value.trim().toLowerCase();
  return props.result?.diagnostics.filter(item =>
    (engine.value === 'all' || (engine.value === 'ts' ? item.source !== 'oxlint' : item.source === engine.value))
    && (!errorsOnly.value || item.severity === 'error')
    && [item.file, item.code, item.message].some(value => value.toLowerCase().includes(term)),
  ) ?? [];
});
const recent = computed(() => {
  const start = Date.now() - 24 * 60 * 60 * 1000;
  return props.history.filter(point => Date.parse(point.timestamp) >= start);
});
const lastCheck = computed(() => props.result?.engineStatus.typecheck.lastUpdatedAt);

function exportResult() {
  if (!props.result) return;
  const url = URL.createObjectURL(new Blob([JSON.stringify(props.result, null, 2)], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'quiteer-loom-diagnostics.json';
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
</script>

<template>
  <section class="page-content diagnostics-page">
    <header class="loom-page-heading">
      <div><h1>项目诊断</h1><p>{{ notice || '诊断已就绪' }}<template v-if="!notice && lastCheck"> · {{ new Date(lastCheck).toLocaleString('zh-CN') }}</template></p></div>
      <div class="inline-group">
        <SButton size="sm" variant="outline" :disabled="!result" @click="exportResult">导出 JSON</SButton>
        <SButton v-if="health" size="sm" color="primary" :disabled="scanning || loading" @click="emit('scan')">
          <SIcon :icon="pluginIcon('lucide:refresh-cw')" /> {{ scanning ? '诊断中…' : '重新诊断' }}
        </SButton>
        <SButton v-else size="sm" color="primary" :disabled="loading || !project.trim()" @click="emit('connect')">{{ loading ? '连接中…' : '启动守护进程' }}</SButton>
      </div>
    </header>

    <SAlert v-if="error" color="warning" variant="soft" title="守护进程连接提示" :description="error" />
    <SCard title="诊断趋势（近 24 小时）" title-as="h2" :scrollable="false" class="loom-diagnostic-chart">
      <div class="loom-chart-layout">
        <DiagnosticTrend v-if="recent.length" :history="recent" />
        <SEmpty v-else size="sm" description="近 24 小时暂无诊断采样" />
        <dl class="loom-chart-summary">
          <div><dt><i class="loom-chart-key loom-chart-key--error" /> 错误</dt><dd>{{ result?.summary.errorCount ?? '—' }}</dd></div>
          <div><dt><i class="loom-chart-key loom-chart-key--warning" /> 警告</dt><dd>{{ result?.summary.warningCount ?? '—' }}</dd></div>
          <div><dt>涉及文件</dt><dd>{{ result?.summary.totalFiles ?? '—' }}</dd></div>
        </dl>
      </div>
    </SCard>

    <SCard :scrollable="false" class="loom-diagnostic-results">
      <template #header>
        <div class="panel-heading">
          <div class="inline-group">
            <SSelect :model-value="engine" :items="engines" size="sm" :trigger-props="{ 'aria-label': '筛选诊断引擎' }"
              @update:model-value="engine = String($event ?? 'all')" />
            <SButton size="sm" :aria-pressed="errorsOnly" :variant="errorsOnly ? 'soft' : 'outline'" @click="errorsOnly = !errorsOnly">仅看错误</SButton>
            <SInput v-model="query" size="sm" clearable placeholder="搜索诊断消息、文件路径…" :control-props="{ 'aria-label': '搜索诊断' }" />
          </div>
          <span class="muted">{{ result ? `显示 ${filtered.length} / ${result.diagnostics.length} 条` : '尚无结果' }}</span>
        </div>
      </template>
      <ul v-if="filtered.length" class="loom-diagnostic-list">
        <li v-for="(item, index) in filtered" :key="`${item.file}:${item.line}:${item.column}:${item.code}:${index}`">
          <STag size="sm" variant="soft" :color="item.severity === 'error' ? 'destructive' : item.severity === 'warning' ? 'warning' : 'secondary'">
            {{ item.severity === 'error' ? '错误' : item.severity === 'warning' ? '警告' : '信息' }}
          </STag>
          <div>
            <code>{{ item.file }}:{{ item.line }}:{{ item.column }}</code>
            <p>{{ item.code }} · {{ item.message }} <STag size="sm" variant="soft">{{ item.source }}</STag></p>
          </div>
          <div class="inline-group">
            <SButton size="sm" variant="outline" @click="emit('copy', `${item.file}:${item.line}:${item.column}`, '文件位置')">复制位置</SButton>
            <SButton size="sm" variant="outline" @click="emit('copy', `${item.file}:${item.line}:${item.column} [${item.source}] ${item.code}: ${item.message}`, '诊断供 Agent 使用')">复制给 Agent</SButton>
          </div>
        </li>
      </ul>
      <SEmpty v-else size="sm" :description="!result ? notice : result.diagnostics.length ? '当前筛选下无匹配诊断' : notice || '当前没有诊断问题'" />
    </SCard>

    <details v-if="health || preflight" class="loom-environment">
      <summary>守护进程与项目环境</summary>
      <p v-if="health">PID {{ health.pid }} · <code>{{ health.socketPath }}</code></p>
      <p v-if="health">Lint {{ health.engines.lint.name }} · 类型检查 {{ health.engines.typecheck.name }} · 工作区 <code>{{ health.projectHash }}</code></p>
      <p v-if="preflight">ESLint 模式 {{ preflight.eslintMode }} · 类型检查通道 {{ preflight.recommendedTypecheck }}</p>
      <pre v-if="result?.compactText" class="code-block">{{ result.compactText }}</pre>
      <div v-if="health" class="inline-group">
        <SButton size="sm" variant="outline" :disabled="loading" @click="emit('connect')">重新同步</SButton>
        <SButton size="sm" variant="outline" color="destructive" @click="emit('stop')">停止守护进程</SButton>
      </div>
    </details>
  </section>
</template>

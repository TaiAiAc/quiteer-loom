<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { SAlert, SButton, SCard, SEmpty, SInput, SSelect, STag } from '@vean/ui';
import { operationHistory, revealHistoryExport, type OperationEntry } from '../composables/useShadowBridge';
import type { ConfirmationRequest } from './ConfirmActionDialog.vue';

import { historyPluginDisabled } from '../modules/pluginMarketplace';
import type { PluginEntry } from '../services/pluginMarketplaceApi';

const pluginFilter = ref('all');
const props = defineProps<{ projectRoot: string; plugins: PluginEntry[] }>();
const emit = defineEmits<{ requestConfirm: [request: ConfirmationRequest]; restored: [kind: string] }>();
const search = ref(''), status = ref('all'), scope = ref('all'), page = ref(0);
const rows = ref<OperationEntry[]>([]), total = ref(0), loading = ref(false), acting = ref(false);
const error = ref(''), notice = ref(''), exported = ref('');
const statusLabels: Record<string, string> = { success: '成功', failed: '失败', pending: '执行中', interrupted: '结果待核对' };
const statusColors = { success: 'success', failed: 'destructive', pending: 'info', interrupted: 'warning' } as const;
const timeOfDay = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const pluginState = computed(() => new Map(props.plugins.map(p => [p.id, p])));
const filters = computed(() => ({ pluginId: pluginFilter.value === 'all' ? undefined : pluginFilter.value, project: scope.value === 'project' ? props.projectRoot : '', status: status.value === 'all' ? '' : status.value, search: search.value.trim() }));
let generation = 0;
async function load(targetPage = page.value) {
  const serial = ++generation;
  loading.value = true;
  error.value = '';
  try {
    const result = await operationHistory<{ items: OperationEntry[]; total: number; page: number; unreadable?: string[] }>({ action: 'list', ...filters.value, page: targetPage });
    if (serial === generation) {
      rows.value = result.items;
      total.value = result.total;
      page.value = result.page;
      if (result.unreadable?.length) error.value = '历史不完整，无法读取：' + result.unreadable.join('、');
    }
  } catch (err) { if (serial === generation) error.value = String(err); }
  finally { if (serial === generation) loading.value = false; }
}
watch(filters, (_value, _old, cleanup) => {
  ++generation;
  const timer = window.setTimeout(() => void load(0), 180);
  cleanup(() => window.clearTimeout(timer));
}, { immediate: true });
async function act(work: () => Promise<void>) {
  if (acting.value) return;
  acting.value = true; error.value = ''; notice.value = '';
  try { await work(); } catch (err) { error.value = String(err); }
  finally { acting.value = false; }
}
function requestRestore(row: OperationEntry) {
  return act(async () => {
    const preview = await operationHistory<{ token: string; conflicts: number; targets: string[]; kind: string; description?: string }>({ action: 'preview', id: row.id });
    const details = preview.description || `将恢复 ${preview.targets.length} 项本地数据。恢复动作也会保存为一条新记录。`;
    const conflict = preview.conflicts ? ` 其中 ${preview.conflicts} 项有后续改动，确认后会覆盖这些改动。` : '';
    emit('requestConfirm', { title: preview.kind === 'feishu' ? '恢复到飞书原表？' : '恢复到这次操作之前？',
      message: `${row.action} · ${preview.targets.slice(0, 4).join('、')}。${details}${conflict}`,
      confirmLabel: '确认恢复', danger: true, onConfirm: () => act(async () => {
        const result = await operationHistory<{ restored: boolean }>({ action: 'restore', id: row.id, token: preview.token, confirmed: true });
        notice.value = result.restored ? '已恢复数据并保存操作记录。' : '数据已经处于所选状态。';
        emit('restored', preview.kind);
        await load();
      }) });
  });
}
function remove(row: OperationEntry) {
  emit('requestConfirm', { title: '清理这条操作记录？', message: `「${row.action}」的历史和对应恢复数据会被删除。`,
    confirmLabel: '确认清理', danger: true, onConfirm: () => act(async () => {
      await operationHistory({ action: 'remove', id: row.id, confirmed: true }); await load();
    }) });
}
function exportRows() {
  return act(async () => {
    const result = await operationHistory<{ path: string; count: number }>({ action: 'export-file', ...filters.value });
    exported.value = result.path; notice.value = `已导出 ${result.count} 条记录到 ${result.path}`; await load();
  });
}
</script>

<template>
  <section class="page-content loom-history">
    <SCard split title="操作记录" title-as="h1" :scrollable="false" :ui="{ content: 'section-stack' }">
      <div class="inline-group history-filters" role="group" aria-label="操作记录筛选">
        <SInput v-model="search" class="history-search" size="sm" placeholder="搜索操作、对象或编号"
          :control-props="{ 'aria-label': '搜索操作记录' }" clearable />
        <SSelect v-model="scope" class="history-filter" size="sm"
          :items="[{ label: '全部工作区', value: 'all' }, ...(projectRoot ? [{ label: '当前项目', value: 'project' }] : [])]"
          :trigger-props="{ 'aria-label': '记录范围' }" />
        <SSelect v-model="pluginFilter" size="sm" :items="[{label:'全部插件',value:'all'}, ...Array.from(pluginState, ([value,p]) => ({ value, label:p.name }))]" :trigger-props="{ 'aria-label':'插件筛选' }" />
        <SSelect v-model="status" class="history-filter" size="sm"
          :items="[{ label: '全部结果', value: 'all' }, ...Object.entries(statusLabels).map(([value,label]) => ({ value, label }))]"
          :trigger-props="{ 'aria-label': '操作结果' }" />
        <div class="inline-group history-filter-actions">
          <SButton size="sm" variant="outline" :disabled="acting" @click="load()">刷新</SButton>
          <SButton size="sm" variant="outline" :disabled="acting || loading" @click="exportRows">导出记录</SButton>
        </div>
      </div>
      <SAlert v-if="error" title="操作记录提示" :description="error" color="warning" />
      <div v-if="notice" class="inline-group export-note" role="status">{{ notice }}
        <SButton v-if="exported" size="sm" variant="pure" @click="act(() => revealHistoryExport(exported))">在文件夹中显示</SButton>
      </div>
      <p v-if="loading" role="status">正在读取操作记录…</p>
      <SEmpty v-else-if="!rows.length && !error" description="没有符合条件的操作记录" size="sm" />
      <ol v-if="rows.length" class="history-timeline">
        <li v-for="row in rows" :key="row.id">
          <div class="record-row">
            <div class="section-stack history-details">
              <h2><time :datetime="new Date(row.at).toISOString()" :title="new Date(row.at).toLocaleString()">{{ timeOfDay.format(row.at) }}</time> · {{ row.action }} <STag v-if="historyPluginDisabled(row, projectRoot, pluginState)" size="sm" color="secondary">已禁用</STag></h2>
              <div class="inline-group">
                <STag size="sm" variant="soft" :color="statusColors[row.status as keyof typeof statusColors] || 'accent'">
                  <span class="history-status-dot" />{{ statusLabels[row.status] || row.status }}
                </STag>
                <span class="muted">{{ row.caller === 'desktop' ? '桌面端' : row.caller }} · {{ row.project || '本机' }}</span>
              </div>
              <span v-if="row.target">{{ row.target }}</span>
              <small v-if="row.restoreUncertain">恢复请求已发出，请到飞书原表核对结果。</small>
              <small class="muted">编号 {{ row.id }}<template v-if="row.parent"> · 来源 {{ row.parent }}</template></small>
            </div>
            <div class="inline-group">
              <SButton v-if="row.restorable" size="sm" variant="outline" :disabled="acting" @click="requestRestore(row)">恢复数据</SButton>
              <SButton size="sm" variant="pure" :disabled="acting || row.status === 'pending'" @click="remove(row)">清理记录</SButton>
            </div>
          </div>
        </li>
      </ol>
      <div v-if="total" class="inline-group">
        <SButton size="sm" variant="pure" :disabled="page === 0 || loading" @click="load(page - 1)">上一页</SButton>
        <span>{{ page + 1 }} / {{ Math.ceil(total / 30) }} · 共 {{ total }} 条</span>
        <SButton size="sm" variant="pure" :disabled="(page + 1) * 30 >= total || loading" @click="load(page + 1)">下一页</SButton>
      </div>
    </SCard>
  </section>
</template>
<style scoped>
.history-filters > .history-search {
  flex: 1 1 12rem;
  min-inline-size: 0;
}

.history-filters > :deep(.history-filter) {
  flex: 0 1 8rem;
  min-inline-size: 0;
}

.history-filter-actions {
  margin-inline-start: auto;
}

.history-details, .export-note { min-width: 0; overflow-wrap: anywhere; }
</style>

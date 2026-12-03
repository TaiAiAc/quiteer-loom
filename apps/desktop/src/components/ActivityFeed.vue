<script setup lang="ts">
import type { ActivityEvent } from '@shadow/protocol';
import { SButton, SCard, SDialog, SEmpty, SInput, SLabel, SPagination, SSelect, STable, STag, STimeField, type TableColumn } from '@vean/ui';
import { computed, onMounted, ref, shallowRef, watch } from 'vue';
import { dbQueryTelemetryHistory } from '../composables/useShadowBridge';
import { callerDisplayName, toolDisplayName } from '../modules/telemetry-display';

const props = defineProps<{ projectRoot: string; events: readonly ActivityEvent[] }>();
const emit = defineEmits<{ refreshActivity: [] }>();

const historyLimit = 500;
const pageSize = 10;
const allActions = '<all>';
const timeOptions = [
  { value: 'all', label: '全部时间' },
  { value: 'hour', label: '最近 1 小时' },
  { value: 'today', label: '今天' },
  { value: 'week', label: '最近 7 天' },
  { value: 'custom', label: '自定义时间' },
];
const timeFilter = ref('all');
const rangeOpen = ref(false);
const startDate = ref('');
const endDate = ref('');
const startTime = shallowRef<Date>();
const endTime = shallowRef<Date>();
const appliedTime = shallowRef<{ start: number; end: number }>();
const rangeTimeFormat = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const appliedRangeLabel = computed(() => {
  const range = appliedTime.value;
  if (!range) return '';
  return `${rangeTimeFormat.format(range.start)} → ${rangeTimeFormat.format(range.end)}`;
});
function combineDateTime(day: string, time?: Date): number | undefined {
  if (!day || !time) return undefined;
  const date = new Date(`${day}T00:00:00`);
  const timestamp = date.setHours(time.getHours(), time.getMinutes(), 0, 0);
  return Number.isFinite(timestamp) ? timestamp : undefined;
}

const draftStart = computed(() => combineDateTime(startDate.value, startTime.value));
const draftEnd = computed(() => combineDateTime(endDate.value, endTime.value));
const reversedRange = computed(() => draftStart.value !== undefined && draftEnd.value !== undefined && draftStart.value > draftEnd.value);
const invalidRange = computed(() => draftStart.value === undefined || draftEnd.value === undefined || reversedRange.value);
const action = ref(allActions);
const hasActionFilter = computed(() => action.value !== allActions);
const page = ref(1);
const rows = shallowRef<ActivityEvent[]>([]);
const now = ref(Date.now());

function remember(events: readonly ActivityEvent[]) {
  const byId = new Map(rows.value.map(event => [event.id, event]));
  for (const event of events) byId.set(event.id, event);
  const newestFirst = [...byId.values()];
  newestFirst.sort((a, b) => (Date.parse(b.timestamp) || 0) - (Date.parse(a.timestamp) || 0));
  rows.value = newestFirst.slice(0, historyLimit);
  now.value = Date.now();
}

async function loadHistory() {
  if (!props.projectRoot.trim()) return;
  const history = await dbQueryTelemetryHistory(props.projectRoot, historyLimit);
  remember([...history, ...props.events]);
}

function refresh() {
  emit('refreshActivity');
  void loadHistory();
}

onMounted(loadHistory);
watch(() => props.events, remember, { immediate: true });

const actionCounts = computed(() => {
  const counts = new Map<string, number>();
  for (const { tool } of rows.value) counts.set(tool, (counts.get(tool) ?? 0) + 1);
  return counts;
});

const actionOptions = computed(() => {
  const tools = [...actionCounts.value.keys()];
  if (hasActionFilter.value && !actionCounts.value.has(action.value)) tools.push(action.value);
  const items = tools.map(tool => ({ value: tool, label: toolDisplayName(tool) }));
  items.sort((a, b) => a.label.localeCompare(b.label, 'zh-CN'));
  return [{ value: allActions, label: '全部动作' }, ...items];
});

function localDayStart(date: Date, offset = 0) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + offset).getTime();
}

const timeBounds = computed(() => {
  const reference = new Date(now.value);
  switch (timeFilter.value) {
    case 'hour': return [reference.getTime() - 3_600_000, Infinity];
    case 'today': return [localDayStart(reference), Infinity];
    case 'week': return [reference.getTime() - 7 * 86_400_000, Infinity];
    case 'custom': return appliedTime.value ? [appliedTime.value.start, appliedTime.value.end + 60_000] : undefined;
    default: return undefined;
  }
});

const hasFilters = computed(() => hasActionFilter.value || timeFilter.value !== 'all');
const filtered = computed(() => {
  const bounds = timeBounds.value;
  return rows.value.filter(event => {
    if (hasActionFilter.value && event.tool !== action.value) return false;
    if (!bounds) return true;
    const timestamp = Date.parse(event.timestamp);
    return timestamp >= bounds[0] && timestamp < bounds[1];
  });
});
const firstIndex = computed(() => (page.value - 1) * pageSize);
const visibleRows = computed(() => filtered.value.slice(firstIndex.value, firstIndex.value + pageSize));
const resultSummary = computed(() => filtered.value.length
  ? `第 ${firstIndex.value + 1}–${firstIndex.value + visibleRows.value.length} 条，共 ${filtered.value.length} 条`
  : '0 条匹配记录');

watch([timeFilter, appliedTime, action], () => {
  page.value = 1;
  now.value = Date.now();
});
watch(() => filtered.value.length, total => {
  page.value = Math.min(page.value, Math.max(1, Math.ceil(total / pageSize)));
});

function resetFilters() {
  timeFilter.value = 'all';
  rangeOpen.value = false;
  appliedTime.value = undefined;
  action.value = allActions;
}

function formatDateInput(date: Date) {
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

function openTimeRange() {
  const currentMinute = Math.floor(Date.now() / 60_000) * 60_000;
  const range = appliedTime.value ?? { start: currentMinute - 3_600_000, end: currentMinute };
  const start = new Date(range.start);
  const end = new Date(range.end);
  startDate.value = formatDateInput(start);
  endDate.value = formatDateInput(end);
  startTime.value = start;
  endTime.value = end;
  rangeOpen.value = true;
}

function selectTimeFilter(value: string | null | undefined) {
  if (value === 'custom') openTimeRange();
  else if (value) timeFilter.value = value;
}

function selectWholeDays() {
  startTime.value = new Date(2000, 0, 1, 0, 0);
  endTime.value = new Date(2000, 0, 1, 23, 59);
}

function applyTimeRange() {
  const start = draftStart.value;
  const end = draftEnd.value;
  if (start === undefined || end === undefined || start > end) return;
  appliedTime.value = { start, end };
  timeFilter.value = 'custom';
  rangeOpen.value = false;
}

const timestampFormat = new Intl.DateTimeFormat(undefined, {
  month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});
function formatActivityTimestamp(timestamp: string) {
  const time = Date.parse(timestamp);
  return Number.isFinite(time) ? timestampFormat.format(time) : timestamp;
}

const activityColumns: TableColumn<ActivityEvent>[] = [
  { accessorKey: 'timestamp', header: '时间' },
  { accessorKey: 'caller', header: '来源 Agent' },
  { accessorKey: 'tool', header: '动作' },
  { accessorKey: 'files', header: '目标文件' },
  { accessorKey: 'durationMs', header: '耗时' },
  { accessorKey: 'status', header: '结果' },
  { accessorKey: 'estimatedTokensSaved', header: '省流' },
];
</script>

<template>
  <SCard :scrollable="false" :header-props="{ class: 'panel-heading' }">
    <template #header>
      <div>
        <h2 class="panel-title">实时调用轨迹</h2>
        <div class="muted">查看当前仓库最近的调用记录。</div>
      </div>
      <SButton color="primary" variant="soft" size="sm" @click="refresh">刷新轨迹</SButton>
    </template>
    <div class="activity-filters">
      <div class="activity-filter">
        <SSelect :model-value="timeFilter" :items="timeOptions" size="sm"
          :trigger-props="{ 'aria-label': '时间筛选' }"
          @update:model-value="selectTimeFilter" />
      </div>
      <SButton v-if="timeFilter === 'custom'" class="activity-range-trigger" size="sm" variant="outline"
        :aria-label="appliedRangeLabel ? `修改起止时间，${appliedRangeLabel}` : '设置起止时间'"
        :title="appliedRangeLabel || undefined" @click="openTimeRange">
        <span class="activity-text">{{ appliedRangeLabel || '设置起止时间' }}</span>
      </SButton>
      <div class="activity-filter">
        <SSelect v-model="action" :items="actionOptions" size="sm" :trigger-props="{ 'aria-label': '动作筛选' }">
          <template #item-trailing="{ item }">
            <span v-if="item.value !== allActions" class="activity-action-count" aria-hidden="true">
              {{ actionCounts.get(item.value) ?? 0 }}
            </span>
          </template>
        </SSelect>
      </div>
      <SButton v-if="hasFilters" size="sm" variant="ghost" @click="resetFilters">清除筛选</SButton>
    </div>
    <SDialog v-model:open="rangeOpen" title="自定义时间" :ui="{ content: 'field-focus-gutter' }">
      <div class="activity-time-range">
        <div class="activity-time-field">
          <SLabel for="activity-start-date">开始</SLabel>
          <div class="activity-time-inputs">
            <SInput id="activity-start-date" v-model="startDate" type="date" :control-props="{ 'aria-label': '开始日期' }" />
            <STimeField v-model="startTime" granularity="minute" :hour-cycle="24" locale="zh-CN" aria-label="开始时间" />
          </div>
        </div>
        <div class="activity-time-field">
          <SLabel for="activity-end-date">结束</SLabel>
          <div class="activity-time-inputs">
            <SInput id="activity-end-date" v-model="endDate" type="date" :control-props="{ 'aria-label': '结束日期' }" />
            <STimeField v-model="endTime" granularity="minute" :hour-cycle="24" locale="zh-CN" aria-label="结束时间" />
          </div>
        </div>
        <p v-if="reversedRange" class="muted" role="status">结束时间应晚于或等于开始时间。</p>
      </div>
      <template #footer>
        <SButton variant="outline" size="sm" class="activity-whole-day" @click="selectWholeDays">使用全天</SButton>
        <SButton variant="ghost" size="sm" @click="rangeOpen = false">取消</SButton>
        <SButton color="primary" size="sm" :disabled="invalidRange" @click="applyTimeRange">应用时间范围</SButton>
      </template>
    </SDialog>
    <SEmpty v-if="!filtered.length" size="sm"
      :description="rows.length && hasFilters ? '当前条件下没有匹配的调用。' : '当前仓库还没有调用记录。'" />
    <STable v-else
      :data="visibleRows"
      :columns="activityColumns"
      :row-key="(row) => row.id"
      :content-props="{ 'aria-label': '实时调用轨迹' }"
      :ui="{ scroll: 'activity-table-scroll', content: 'activity-table' }"
      size="sm"
      bordered
      rounded
    >
      <template #timestamp="{ row: ev }">
        <time class="mono muted" :datetime="ev.timestamp" :title="new Date(ev.timestamp).toLocaleString()">{{ formatActivityTimestamp(ev.timestamp) }}</time>
      </template>
      <template #caller="{ row: ev }">
        <STag :color="ev.caller === 'codex' || ev.caller === 'antigravity' ? 'primary' : 'accent'" variant="soft" size="sm">{{ callerDisplayName(ev.caller) }}</STag>
      </template>
      <template #tool="{ row: ev }">
        <div class="activity-text" :title="`${toolDisplayName(ev.tool)} · ${ev.tool}`">
          {{ toolDisplayName(ev.tool) }}
          <small v-if="toolDisplayName(ev.tool) !== ev.tool" class="mono muted activity-text">{{ ev.tool }}</small>
        </div>
      </template>
      <template #files="{ row: ev }">
        <span class="mono muted activity-text"
          :title="ev.files.length ? ev.files.join(', ') : (ev.note || '全项目')">{{ ev.files.length ? ev.files.join(', ') : (ev.note || '全项目') }}</span>
      </template>
      <template #durationMs="{ row: ev }">
        <span class="mono">{{ ev.durationMs }}ms</span>
      </template>
      <template #status="{ row: ev }">
        <STag :color="ev.status === 'ok' ? 'primary' : 'accent'" variant="soft" size="sm">
            {{ ev.errorCount === 0 ? '0E 通过' : `${ev.errorCount}E ${ev.warningCount}W` }}
          </STag>
      </template>
      <template #estimatedTokensSaved="{ row: ev }">
        <span class="mono muted">-{{ ev.estimatedTokensSaved }}t</span>
      </template>
    </STable>
    <template #footer v-if="rows.length">
      <div class="record-row activity-footer">
        <p role="status" class="muted">{{ resultSummary }}</p>
        <SPagination v-if="filtered.length > pageSize" v-model:page="page" size="sm"
          :page-size="pageSize" :total="filtered.length" :show-first-or-last="false"
          :list-props="{ 'aria-label': '调用轨迹分页' }" />
      </div>
    </template>
  </SCard>
</template>

<style scoped>
.activity-filters {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  margin-block-end: 0.75rem;
}

.activity-filter {
  flex: 0 1 12rem;
  min-inline-size: 0;
}

.activity-filters > button {
  flex: none;
  white-space: nowrap;
}

.activity-filters > .activity-range-trigger {
  min-inline-size: 0;
  max-inline-size: 55%;
}

.activity-action-count {
  margin-inline-start: 0.5rem;
  color: hsl(var(--muted-foreground));
  font-variant-numeric: tabular-nums;
}

.activity-time-range {
  display: grid;
  gap: 0.875rem;
}

.activity-time-field {
  display: grid;
  gap: 0.5rem;
}

.activity-time-inputs {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(5rem, 0.5fr);
  align-items: center;
  gap: 0.625rem;
}

.activity-whole-day {
  margin-inline-end: auto;
}

.activity-time-range p {
  margin: 0;
}

:deep(.activity-table) {
  inline-size: 100%;
  table-layout: fixed;
}

:deep(.activity-table-scroll) {
  overflow: visible;
}

:deep(.activity-table th:nth-child(1)) { inline-size: 7rem; }
:deep(.activity-table th:nth-child(2)) { inline-size: 4.75rem; }
:deep(.activity-table th:nth-child(3)) { inline-size: 23%; }
:deep(.activity-table th:nth-child(5)) { inline-size: 2.75rem; }
:deep(.activity-table th:nth-child(6)) { inline-size: 4.75rem; }
:deep(.activity-table th:nth-child(7)) { inline-size: 4.5rem; }

:deep(.activity-table td) {
  overflow-wrap: anywhere;
}

.activity-text {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.activity-footer {
  inline-size: 100%;
}

.activity-footer p {
  margin: 0;
}
</style>

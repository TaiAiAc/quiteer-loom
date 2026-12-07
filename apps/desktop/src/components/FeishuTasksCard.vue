<script setup lang="ts">
import { computed, nextTick, shallowRef, watch } from 'vue';
import { SAlert, SButton, SCard, SClipboard, SDialog, SEmpty, SSelect, SSwitch, STable, STag, type TableColumn } from '@vean/ui';
import type { FeishuTaskDetail, FeishuTaskStatus, FeishuTaskSummary } from '@shadow/protocol';
import { readFeishuTasks, type FeishuSessionState } from '../composables/useShadowBridge';

const props = defineProps<{ session: FeishuSessionState }>();
const tasklist = shallowRef('');
const status = shallowRef<FeishuTaskStatus>('open');
const refreshKey = shallowRef(0);
const lists = shallowRef<Array<{ guid: string; name: string }>>([]);
const tasks = shallowRef<FeishuTaskSummary[]>([]);
const pending = shallowRef(false);
const listError = shallowRef('');
const allowComplete = shallowRef<boolean>();
const saving = shallowRef(false);
const settingsError = shallowRef('');
const selected = shallowRef<FeishuTaskSummary>();
const detail = shallowRef<FeishuTaskDetail>();
const detailError = shallowRef('');
let opener: HTMLElement | undefined;
let settingsRevision = 0;

const filters = [
  { label: '未完成', value: 'open' },
  { label: '已完成', value: 'completed' },
];
const listOptions = computed(() => [{ label: '我负责的', value: '' },
  ...lists.value.map(list => ({ label: list.name, value: list.guid }))]);
const listNames = computed(() => new Map(lists.value.map(list => [list.guid, list.name])));
const columns: TableColumn<FeishuTaskSummary>[] = [
  { accessorKey: 'title', header: '标题', minSize: 170 },
  { accessorKey: 'status', header: '状态', size: 90 },
  { accessorKey: 'due', header: '截止时间', minSize: 135 },
  { accessorKey: 'tasklists', header: '所属清单', minSize: 120 },
  { accessorKey: 'updated_at', header: '更新时间', minSize: 135 },
];
const fields = computed(() => Object.entries(detail.value?.task ?? {})
  .filter(([key, value]) => !['guid', 'summary', 'description'].includes(key) && value != null));
const dateTime = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'short' });
const dateOnly = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeZone: 'UTC' });

function formatTime(timestamp: unknown, allDay = false) {
  const date = new Date(Number(timestamp));
  return Number(timestamp) > 0 && Number.isFinite(date.valueOf()) ? (allDay ? dateOnly : dateTime).format(date) : '—';
}

function fieldText(key: string, value: unknown) {
  if (['created_at', 'updated_at', 'completed_at'].includes(key)) return formatTime(value);
  if ((key === 'due' || key === 'start') && value && typeof value === 'object' && 'timestamp' in value) {
    return formatTime(value.timestamp, 'is_all_day' in value && value.is_all_day === true);
  }
  return typeof value === 'string' ? value : JSON.stringify(value, null, 2);
}

function errorText(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

watch(() => props.session, () => {
  selected.value = undefined;
  lists.value = [];
  tasklist.value = '';
});

watch([tasklist, status, refreshKey, () => props.session], async ([list, filter, refresh, session], _, onCleanup) => {
  let current = true;
  onCleanup(() => { current = false; });
  tasks.value = [];
  listError.value = '';
  pending.value = false;
  if (!session.loggedIn && !refresh) return;
  pending.value = true;
  try {
    const result = await readFeishuTasks('list', { tasklist: list || undefined, status: filter });
    if (!current) return;
    lists.value = result.tasklists;
    tasks.value = result.tasks;
  } catch (error) {
    if (current) listError.value = errorText(error);
  } finally {
    if (current) pending.value = false;
  }
}, { immediate: true });

watch(refreshKey, async (_, __, onCleanup) => {
  let current = true;
  onCleanup(() => { current = false; });
  if (saving.value) return;
  const revision = settingsRevision;
  try {
    const result = await readFeishuTasks('settings');
    if (current && revision === settingsRevision) {
      allowComplete.value = result.allowComplete;
      settingsError.value = '';
    }
  } catch (error) {
    if (current && revision === settingsRevision) settingsError.value = errorText(error);
  }
}, { immediate: true });

async function saveSetting(value: boolean) {
  if (saving.value) return;
  settingsRevision++;
  saving.value = true;
  settingsError.value = '';
  try {
    allowComplete.value = (await readFeishuTasks('settings', { allowComplete: value })).allowComplete;
  } catch (error) {
    settingsError.value = errorText(error);
  } finally {
    saving.value = false;
  }
}

function openTask(event: MouseEvent, task: FeishuTaskSummary) {
  const target = event.currentTarget;
  opener = target instanceof HTMLButtonElement ? target
    : target instanceof HTMLElement ? target.querySelector('button') ?? undefined : undefined;
  selected.value = task;
}

async function closeTask() {
  selected.value = undefined;
  await nextTick();
  opener?.focus();
}

watch(selected, async (task, _, onCleanup) => {
  let current = true;
  onCleanup(() => { current = false; });
  detail.value = undefined;
  detailError.value = '';
  if (!task) return;
  try {
    const result = await readFeishuTasks('show', { taskGuid: task.task_guid });
    if (current) detail.value = result;
  } catch (error) {
    if (current) detailError.value = errorText(error);
  }
});
</script>

<template>
  <SCard :scrollable="false" :header-props="{ class: 'panel-heading' }">
    <template #header>
      <h2 class="panel-title">飞书任务</h2>
    </template>
    <div class="section-stack task-body">
      <div class="inline-group">
        <SSelect v-model="tasklist" :items="listOptions" size="sm" class="task-list-filter" :trigger-props="{ 'aria-label': '任务清单' }" />
        <SSelect v-model="status" :items="filters" size="sm" class="task-status-filter" :trigger-props="{ 'aria-label': '任务状态' }" />
        <SButton size="sm" variant="outline" :disabled="pending" @click="refreshKey++">刷新</SButton>
        <label class="inline-group task-policy">
          <SSwitch size="sm" :model-value="allowComplete ?? false" :disabled="saving || allowComplete === undefined"
            :control-props="{ 'aria-label': '允许 Harness 标记完成' }" @update:model-value="saveSetting" />
          允许 Harness 标记完成
        </label>
      </div>
      <SAlert v-if="settingsError" color="warning" :description="settingsError" role="alert" />
      <SAlert v-if="listError" color="warning" :description="listError" role="alert" />
      <p v-else-if="pending" class="muted" role="status">正在读取飞书任务…</p>
      <SEmpty v-else-if="!tasks.length" size="sm"
        :description="session.loggedIn || refreshKey ? '当前筛选下暂无任务。' : '请先在上方绑定飞书个人账号。'" />
      <div v-else class="task-scroll" tabindex="0" role="region" aria-label="飞书任务表格">
        <STable :data="tasks" :columns="columns" :row-key="row => row.task_guid" size="sm" bordered rounded
          :content-props="{ 'aria-label': '飞书任务列表' }"
          @row-click="(event, { rowData }) => openTask(event, rowData)">
          <template #title="{ row }">
            <SButton size="sm" variant="pure" @click.stop="openTask($event, row)">{{ row.title || '未命名任务' }}</SButton>
          </template>
          <template #status="{ row }">
            <STag size="sm" variant="soft" :color="row.status === 'completed' ? 'primary' : 'accent'">
              {{ row.status === 'completed' ? '已完成' : '未完成' }}
            </STag>
          </template>
          <template #due="{ row }">{{ formatTime(row.due?.timestamp, row.due?.is_all_day) }}</template>
          <template #tasklists="{ row }">{{ row.tasklists.map(guid => listNames.get(guid) || guid).join('、') || '—' }}</template>
          <template #updated_at="{ row }">{{ formatTime(row.updated_at) }}</template>
        </STable>
      </div>
    </div>
  </SCard>

  <SDialog :open="Boolean(selected)" :title="selected?.title || '飞书任务详情'"
    @update:open="open => { if (!open) closeTask() }">
    <div v-if="selected" class="section-stack task-detail">
      <div class="inline-group">
        <code>{{ selected.task_guid }}</code>
        <SClipboard :value="selected.task_guid" copy-text="复制 task_guid" copied-text="已复制" size="sm" variant="outline" />
      </div>
      <SAlert v-if="detailError" color="warning" :description="detailError" role="alert" />
      <p v-else-if="!detail" class="muted" role="status">正在读取任务详情…</p>
      <template v-else>
        <section>
          <h3>描述</h3>
          <p class="task-text">{{ detail.task.description || '暂无描述' }}</p>
        </section>
        <section>
          <h3>字段</h3>
          <dl class="task-fields">
            <template v-for="[key, value] in fields" :key="key">
              <dt><code>{{ key }}</code></dt>
              <dd class="task-text">{{ fieldText(key, value) }}</dd>
            </template>
          </dl>
        </section>
        <section>
          <h3>评论</h3>
          <SEmpty v-if="!detail.comments.length" size="sm" description="暂无评论" />
          <ul v-else class="section-stack task-comments">
            <li v-for="entry in detail.comments" :key="entry.id">
              <div class="muted">{{ entry.creator?.name || entry.creator?.id || '飞书用户' }} · {{ formatTime(entry.created_at) }}</div>
              <p class="task-text">{{ entry.content }}</p>
            </li>
          </ul>
        </section>
      </template>
    </div>
    <template #footer>
      <SButton variant="outline" @click="closeTask">关闭</SButton>
    </template>
  </SDialog>
</template>

<style scoped>
.task-body { grid-template-columns: minmax(0, 1fr); }
.task-body :deep(.task-list-filter) { inline-size: min(12rem, 100%); }
.task-body :deep(.task-status-filter) { inline-size: min(7rem, 100%); }
.task-policy { flex-wrap: nowrap; }
.task-scroll { overflow-x: auto; }
.task-scroll :deep(table) { inline-size: 100%; min-inline-size: 40rem; }
.task-detail { overflow-wrap: anywhere; }
.task-detail h3 { margin-block: 0 0.5rem; }
.task-text { white-space: pre-wrap; margin: 0; }
.task-fields { display: grid; grid-template-columns: minmax(0, 10rem) minmax(0, 1fr); gap: 0.5rem 1rem; margin: 0; }
.task-comments { list-style: none; margin: 0; padding: 0; }
</style>

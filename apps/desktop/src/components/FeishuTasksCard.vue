<script setup lang="ts">
import { computed, nextTick, shallowRef, useId, watch } from 'vue';
import { SAlert, SButton, SCard, SClipboard, SEmpty, SInput, SLabel, SSelect, SSwitch, STable, STag, STextarea, type TableColumn } from '@vean/ui';
import type { FeishuTaskDetail, FeishuTaskStatus, FeishuTaskSummary } from '@shadow/protocol';
import { postFeishuTaskComment, readFeishuTasks, type FeishuSessionState } from '../composables/useShadowBridge';

const props = defineProps<{ session: FeishuSessionState }>();
const personalTasks = ':mine';
const tasklist = shallowRef(personalTasks);
const status = shallowRef<FeishuTaskStatus>('open');
const refreshKey = shallowRef(0);
const lists = shallowRef<Array<{ guid: string; name: string }>>([]);
const tasks = shallowRef<FeishuTaskSummary[]>([]);
const search = shallowRef('');
const matchingTasks = computed(() => {
  const term = search.value.trim().toLowerCase();
  return tasks.value.filter(task => [task.title, task.task_id, task.task_guid].some(value => value?.toLowerCase().includes(term)));
});
const pending = shallowRef(false);
const listError = shallowRef('');
const allowComplete = shallowRef<boolean>();
const saving = shallowRef(false);
const settingsError = shallowRef('');
const selected = shallowRef<FeishuTaskSummary>();
const detail = shallowRef<FeishuTaskDetail>();
const detailError = shallowRef('');
const commentId = useId();
const commentDraft = shallowRef('');
const commentError = shallowRef('');
const commentSent = shallowRef(false);
const postingComment = shallowRef(false);
let opener: HTMLElement | undefined;
let settingsRevision = 0;
let commentRevision = 0;

const filters = [
  { label: '未完成', value: 'open' },
  { label: '已完成', value: 'completed' },
];
const listOptions = computed(() => [{ label: '我负责的', value: personalTasks },
  ...lists.value.map(list => ({ label: list.name, value: list.guid }))]);
const listNames = computed(() => new Map(lists.value.map(list => [list.guid, list.name])));
const columns: TableColumn<FeishuTaskSummary>[] = [
  { accessorKey: 'task_id', header: '任务编号', size: 102 },
  { accessorKey: 'title', header: '标题', minSize: 170 },
  { accessorKey: 'status', header: '状态', size: 74 },
  { accessorKey: 'due', header: '截止时间', size: 106 },
  { accessorKey: 'tasklists', header: '所属清单', size: 110 },
  { accessorKey: 'updated_at', header: '更新时间', size: 132 },
];
const dateTime = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'short' });
const dateOnly = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeZone: 'UTC' });
const taskTitle = computed(() => detail.value?.task.summary || selected.value?.title || '未命名任务');
const taskNumber = computed(() => detail.value?.task.task_id || selected.value?.task_id || '');
const taskDescription = computed(() => detail.value?.task.description?.trim() || '');
const taskDue = computed(() => formatSchedule(detail.value?.task.due ?? selected.value?.due));
const taskCompleted = computed(() => {
  const completedAt = detail.value?.task.completed_at;
  return completedAt == null ? selected.value?.status === 'completed' : Number(completedAt) > 0;
});
const taskLists = computed(() => {
  const detailLists = detail.value?.task.tasklists;
  const names = new Set(selected.value?.tasklists.map(guid => listNames.value.get(guid)).filter(Boolean));
  if (Array.isArray(detailLists)) {
    for (const entry of detailLists) {
      if (typeof entry?.name === 'string' && entry.name.trim()) names.add(entry.name);
      else if (listNames.value.has(entry?.tasklist_guid)) names.add(listNames.value.get(entry.tasklist_guid));
    }
  }
  return [...names].join('、');
});
const taskDates = computed(() => {
  const task = detail.value?.task;
  return [
    { label: '开始时间', value: formatSchedule(task?.start) },
    { label: '创建时间', value: formatTime(task?.created_at) },
    { label: '更新时间', value: formatTime(task?.updated_at ?? selected.value?.updated_at) },
    { label: '完成时间', value: formatTime(task?.completed_at) },
  ].filter(date => date.value !== '—');
});
const taskPeople = computed(() => {
  const groups = [
    { label: '负责人', role: 'assignee', members: new Map<string, string>() },
    { label: '关注者', role: 'follower', members: new Map<string, string>() },
  ];
  const members = detail.value?.task.members;
  if (Array.isArray(members)) {
    for (const member of members) {
      if (typeof member?.id !== 'string' || !member.id) continue;
      const group = groups.find(candidate => candidate.role === member.role);
      const name = (typeof member.name === 'string' && member.name.trim()) || detail.value?.memberNames?.[member.id] || '';
      if (group && (name || !group.members.has(member.id))) {
        group.members.set(member.id, name || shortMemberId(member.id));
      }
    }
  }
  return groups;
});
const rawTask = computed(() => detail.value ? JSON.stringify(detail.value.task, null, 2) : '');

function formatTime(timestamp: unknown, allDay = false) {
  const date = new Date(Number(timestamp));
  return Number(timestamp) > 0 && Number.isFinite(date.valueOf()) ? (allDay ? dateOnly : dateTime).format(date) : '—';
}

function formatSchedule(value: unknown) {
  if (value && typeof value === 'object' && 'timestamp' in value) {
    return formatTime(value.timestamp, 'is_all_day' in value && value.is_all_day === true);
  }
  return '—';
}

function shortMemberId(id: string) {
  return id.length > 12 ? `成员 · ${id.slice(-6)}` : id;
}

function commentAuthor(creator?: { id?: string; name?: string }) {
  return creator?.name?.trim() || (creator?.id && (detail.value?.memberNames?.[creator.id] || shortMemberId(creator.id))) || '飞书用户';
}

function shortTaskGuid(guid: string) {
  return guid.length > 12 ? `${guid.slice(0, 8)}…` : guid;
}

function errorText(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

watch(() => props.session, () => {
  selected.value = undefined;
  lists.value = [];
  tasklist.value = personalTasks;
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
    const result = await readFeishuTasks('list', { tasklist: list === personalTasks ? undefined : list, status: filter });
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

async function sendComment() {
  const task = selected.value;
  const text = commentDraft.value.trim();
  if (!task || !detail.value || postingComment.value) return;
  commentSent.value = false;
  commentError.value = '';
  if (!text || [...text].length > 3000) {
    commentError.value = !text ? '请输入评论内容。' : '评论最多 3000 个字符。';
    return;
  }
  const revision = ++commentRevision;
  postingComment.value = true;
  try {
    const posted = await postFeishuTaskComment(task.task_guid, text);
    if (revision !== commentRevision || !detail.value) return;
    const name = posted.creator?.name || props.session.userName;
    const item = { ...posted, creator: { ...posted.creator, name } };
    detail.value = { ...detail.value, comments: [...detail.value.comments.filter(entry => entry.id !== item.id), item] };
    commentDraft.value = '';
    commentSent.value = true;
  } catch (error) {
    if (revision === commentRevision) commentError.value = errorText(error);
  } finally {
    if (revision === commentRevision) postingComment.value = false;
  }
}

watch(selected, async (task, _, onCleanup) => {
  let current = true;
  onCleanup(() => { current = false; });
  commentRevision++;
  postingComment.value = false;
  commentDraft.value = '';
  commentError.value = '';
  commentSent.value = false;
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
  <div class="loom-master-detail">
  <SCard :scrollable="false" split :header-props="{ class: 'panel-heading' }">
    <template #header>
      <h2 class="panel-title">同步列表 ({{ matchingTasks.length }} 项)</h2>
    </template>
    <div class="section-stack task-body">
      <div class="inline-group">
        <SInput v-model="search" size="sm" placeholder="搜索标题、编号或 GUID" :control-props="{ 'aria-label': '搜索飞书任务' }" clearable />
        <SSelect v-model="tasklist" :items="listOptions" size="sm" class="task-list-filter" :trigger-props="{ 'aria-label': '任务清单' }" />
        <SSelect v-model="status" :items="filters" size="sm" class="task-status-filter" :trigger-props="{ 'aria-label': '任务状态' }" />
        <SButton size="sm" class="loom-primary-action" :disabled="pending" @click="refreshKey++">立即同步</SButton>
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
      <SEmpty v-else-if="!matchingTasks.length" size="sm" description="没有匹配的任务。" />
      <div v-else class="task-scroll" tabindex="0" role="region" aria-label="飞书任务表格">
        <STable :data="matchingTasks" :columns="columns" :row-key="row => row.task_guid" size="md"
          :content-props="{ 'aria-label': '飞书任务列表' }"
          @row-click="(event, { rowData }) => openTask(event, rowData)">
          <template #task_id="{ row }">
            <SClipboard class="task-number" size="xs" variant="ghost" fit-content
              :value="row.task_id || row.task_guid" :copy-text="row.task_id || shortTaskGuid(row.task_guid)"
              copied-text="已复制" :aria-label="row.task_id ? `复制任务编号 ${row.task_id}` : `复制任务 GUID ${row.task_guid}`"
              :title="row.task_id || row.task_guid" @click.stop />
          </template>
          <template #title="{ row }">
            <SButton class="task-title-button" size="sm" variant="link" fit-content
              :aria-pressed="selected?.task_guid === row.task_guid" @click.stop="openTask($event, row)">{{ row.title || '未命名任务' }}</SButton>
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

  <SCard split :scrollable="false" class="task-detail-card">
    <template #header>
      <div class="loom-workspace-heading">
        <div><div class="muted">详情面板</div><h2 v-if="selected" class="task-detail-heading">{{ taskTitle }}</h2></div>
        <SButton v-if="selected" size="sm" variant="ghost" aria-label="关闭任务详情" @click="closeTask">收起</SButton>
      </div>
    </template>
    <SEmpty v-if="!selected" size="sm" description="选择列表中的任务查看详情及评论。" />
    <div v-if="selected" class="task-detail">
      <div class="task-reference">
        <span>{{ taskNumber ? '任务编号' : '任务 GUID' }}</span>
        <SClipboard class="task-number" size="xs" variant="ghost" fit-content
          :value="taskNumber || selected.task_guid" :copy-text="taskNumber || selected.task_guid"
          copied-text="已复制" :aria-label="taskNumber ? `复制任务编号 ${taskNumber}` : `复制任务 GUID ${selected.task_guid}`" />
        <SClipboard v-if="taskNumber" :value="selected.task_guid" :copy-text="'GUID · ' + selected.task_guid"
          copied-text="已复制" size="xs" variant="outline" aria-label="复制任务 GUID" />
      </div>
      <dl class="task-overview">
        <div>
          <dt>状态</dt>
          <dd><STag size="sm" variant="soft" :color="taskCompleted ? 'success' : 'primary'">{{ taskCompleted ? '已完成' : '未完成' }}</STag></dd>
        </div>
        <div>
          <dt>截止时间</dt>
          <dd>{{ taskDue === '—' ? '未设置' : taskDue }}</dd>
        </div>
        <div>
          <dt>所属清单</dt>
          <dd>{{ taskLists || '—' }}</dd>
        </div>
      </dl>
      <SAlert v-if="detailError" color="warning" :description="detailError" role="alert" />
      <p v-else-if="!detail" class="muted" role="status">正在读取任务详情…</p>
      <template v-else>
        <div class="task-detail-columns">
          <div class="task-detail-main">
            <section class="task-panel">
              <h3>任务描述</h3>
              <p v-if="taskDescription" class="task-text">{{ taskDescription }}</p>
              <p v-else class="task-empty">暂无描述</p>
            </section>
            <section class="task-panel">
              <h3>评论 <span v-if="detail.comments.length" class="task-count">{{ detail.comments.length }}</span></h3>
              <p v-if="!detail.comments.length" class="task-empty">暂无评论</p>
              <ul v-else class="task-comments">
                <li v-for="entry in detail.comments" :key="entry.id">
                  <div class="task-comment-header">
                    <strong>{{ commentAuthor(entry.creator) }}</strong>
                    <span v-if="entry.created_at" class="task-caption">{{ formatTime(entry.created_at) }}</span>
                  </div>
                  <p class="task-text">{{ entry.content }}</p>
                </li>
              </ul>
              <form class="task-comment-form" method="post" aria-label="发送飞书任务评论" @submit.prevent="sendComment">
                <SLabel :for="commentId">写评论</SLabel>
                <STextarea v-model="commentDraft" :id="commentId" resize="vertical" :readonly="postingComment"
                  :control-props="{ name: 'comment', required: true, rows: 3, 'aria-describedby': commentError ? `${commentId}-error` : undefined }"
                  @update:model-value="commentError = ''; commentSent = false" />
                <p v-if="commentError" :id="`${commentId}-error`" class="task-comment-error" role="alert">{{ commentError }}</p>
                <div class="task-comment-actions">
                  <span class="task-caption" role="status">{{ commentSent ? '评论已发送到飞书' : '' }}</span>
                  <SButton type="submit" size="sm" class="loom-primary-action" :disabled="postingComment">{{ postingComment ? '发送中…' : '发送评论' }}</SButton>
                </div>
              </form>
            </section>
          </div>
          <section class="task-panel task-sidebar">
            <h3>任务信息</h3>
            <p v-if="detail.memberNamesNeedAuthorization" class="task-caption task-name-hint">重新授权飞书后可读取成员姓名。</p>
            <dl class="task-meta">
              <div v-for="group in taskPeople" :key="group.role">
                <dt>{{ group.label }} <span v-if="group.members.size" class="task-count">{{ group.members.size }}</span></dt>
                <dd v-if="group.members.size" class="task-members">
                  <STag v-for="[id, name] in group.members" :key="id" :title="id" size="sm" variant="soft">{{ name }}</STag>
                </dd>
                <dd v-else class="task-caption">—</dd>
              </div>
              <div v-for="date in taskDates" :key="date.label">
                <dt>{{ date.label }}</dt>
                <dd>{{ date.value }}</dd>
              </div>
            </dl>
          </section>
        </div>
        <details class="task-raw">
          <summary>飞书原始字段</summary>
          <pre>{{ rawTask }}</pre>
        </details>
      </template>
    </div>
  </SCard>
  </div>
</template>

<style scoped>
.task-body { grid-template-columns: minmax(0, 1fr); }
.task-body :deep(.task-list-filter) { inline-size: min(12rem, 100%); }
.task-body :deep(.task-status-filter) { inline-size: min(7rem, 100%); }
.task-policy { flex-wrap: nowrap; }
.task-scroll { overflow-x: auto; }
.task-scroll :deep(table) { inline-size: 100%; min-inline-size: 40rem; table-layout: fixed; }
.task-scroll :deep(td) { vertical-align: top; overflow-wrap: anywhere; }
.task-number {
  max-inline-size: 100%;
  padding: 0.25rem;
  text-align: start;
  overflow-wrap: anywhere;
  font-variant-numeric: tabular-nums;
}
.task-reference {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.375rem;
  color: var(--task-muted);
}
.task-title-button {
  display: inline-block;
  max-inline-size: 100%;
  block-size: auto;
  min-block-size: 1.75rem;
  padding: 0.125rem 0.25rem;
  font-size: inherit;
  line-height: 1.55;
  text-align: start;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
:global(.feishu-task-popup) {
  --task-line: hsl(var(--border) / var(--border-alpha, 1));
  --task-muted: hsl(var(--muted-foreground));
  --task-tint: color-mix(in srgb, hsl(var(--muted)) 52%, hsl(var(--popover)));
  inline-size: min(53rem, calc(100vw - 2rem));
  min-inline-size: 0;
  max-block-size: min(46rem, calc(100dvh - 2rem));
  padding: 1.125rem 1.25rem 0.875rem;
  transition-property: none;
}
:global(.feishu-task-popup-title) {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 3;
  overflow: hidden;
  overflow-wrap: anywhere;
  margin-inline-end: 2.125rem;
  font-size: 1.25rem;
  line-height: 1.4;
}
:global(.feishu-task-popup-body) {
  min-block-size: 0;
  scrollbar-gutter: stable;
  overscroll-behavior: contain;
  padding: 0.25rem;
  margin: -0.25rem;
}
:global(.feishu-task-popup-footer) {
  flex-shrink: 0;
  border-block-start: 1px solid var(--task-line);
  padding-block-start: 0.75rem;
}
.task-detail, .task-detail-main { display: grid; align-content: start; gap: 0.875rem; min-inline-size: 0; }
.task-detail { overflow-wrap: anywhere; }
.task-overview {
  display: grid;
  grid-template-columns: minmax(0, 0.7fr) minmax(0, 1fr) minmax(0, 1.3fr);
  margin: 0;
  background: var(--task-tint);
  border: 1px solid var(--task-line);
  border-radius: 0.625rem;
}
.task-overview > div { min-inline-size: 0; padding: 0.75rem 0.875rem; }
.task-overview > div + div { border-inline-start: 1px solid var(--task-line); }
.task-overview dt, .task-meta dt, .task-caption, .task-empty, .task-count { color: var(--task-muted); font-size: 0.8125rem; }
.task-overview dd, .task-meta dd { margin: 0.25rem 0 0; }
.task-overview dd { font-weight: 600; }
.task-detail-columns { display: grid; align-items: start; grid-template-columns: minmax(0, 1.85fr) minmax(0, 1fr); gap: 0.875rem; }
.task-panel { border: 1px solid var(--task-line); border-radius: 0.625rem; padding: 0.875rem; min-inline-size: 0; }
.task-panel h3 { font-size: 0.9375rem; font-weight: 650; margin: 0 0 0.625rem; }
.task-sidebar { background: var(--task-tint); }
.task-text { white-space: pre-wrap; margin: 0; line-height: 1.65; }
.task-empty { margin: 0; }
.task-count { margin-inline-start: 0.25rem; font-variant-numeric: tabular-nums; font-weight: 500; }
.task-meta { margin: 0; }
.task-meta > div + div { border-block-start: 1px solid var(--task-line); margin-block-start: 0.625rem; padding-block-start: 0.625rem; }
.task-members { display: flex; flex-wrap: wrap; gap: 0.3125rem; }
.task-members > :deep(*) { max-inline-size: 100%; white-space: normal; }
.task-comments { list-style: none; margin: 0; padding: 0; }
.task-comments > li + li { border-block-start: 1px solid var(--task-line); margin-block-start: 0.75rem; padding-block-start: 0.75rem; }
.task-comment-header { display: flex; flex-wrap: wrap; align-items: baseline; gap: 0.25rem 0.625rem; margin-block-end: 0.25rem; }
.task-comment-form { display: grid; gap: 0.5rem; border-block-start: 1px solid var(--task-line); margin-block-start: 0.875rem; padding-block-start: 0.75rem; }
.task-comment-actions { display: flex; gap: 0.5rem; align-items: center; justify-content: space-between; }
.task-comment-error { color: hsl(var(--destructive)); margin: 0; }
.task-name-hint { margin: 0 0 0.625rem; }
.task-raw { border: 1px solid var(--task-line); border-radius: 0.625rem; background: var(--task-tint); }
.task-raw summary { padding: 0.625rem 0.875rem; cursor: pointer; font-weight: 550; }
.task-raw pre {
  border-block-start: 1px solid var(--task-line);
  margin: 0;
  padding: 0.75rem 0.875rem;
  font-size: 0.75rem;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
@media (max-width: 42rem) {
  .task-detail-columns { grid-template-columns: minmax(0, 1fr); }
}
@media (max-width: 28rem) {
  .task-overview { grid-template-columns: minmax(0, 1fr); }
  .task-overview > div + div { border-inline-start: 0; border-block-start: 1px solid var(--task-line); }
}
</style>

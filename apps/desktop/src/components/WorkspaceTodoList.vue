<script setup lang="ts">
import { SButton, SCard, SCheckbox, SEmpty, STable, STag, type TableColumn } from '@vean/ui';
import type { WorkspaceTodoItem } from '../composables/useShadowBridge';
import WorkspaceTodoDetails from './WorkspaceTodoDetails.vue';

export type TodoViewMode = 'grid' | 'table';

defineProps<{ todos: WorkspaceTodoItem[]; mode: TodoViewMode; isFiltered: boolean }>();
const emit = defineEmits<{
  toggle: [todo: WorkspaceTodoItem];
  edit: [todo: WorkspaceTodoItem];
  remove: [id: string];
  preview: [src: string];
}>();

const status = {
  pending: { label: '待处理', color: 'accent' },
  'in-progress': { label: '进行中', color: 'info' },
  done: { label: '已完成', color: 'success' },
} as const;
const priority = {
  high: { label: 'P1 高优', color: 'primary' },
  normal: { label: 'P2 普通', color: 'accent' },
} as const;
const columns: TableColumn<WorkspaceTodoItem>[] = [
  { accessorKey: 'completedAt', header: '完成', align: 'center' },
  { accessorKey: 'title', header: '待办' },
  { accessorKey: 'priority', header: '优先级' },
  { accessorKey: 'status', header: '状态' },
  { accessorKey: 'createdAt', header: '创建时间' },
  { accessorKey: 'id', header: '操作', align: 'end' },
];
const dates = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium' });
function formatCreated(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : dates.format(date);
}
</script>

<template>
  <SEmpty v-if="!todos.length" size="sm"
    :description="isFiltered ? '没有符合当前筛选条件的待办。' : '暂无待办，可点击「新增待办」创建。'" />
  <div v-else-if="mode === 'grid'" class="todo-grid">
    <SCard v-for="todo in todos" :key="todo.id" size="md" :scrollable="false" split
      :title="todo.title" title-as="h2" :title-props="{ class: todo.status === 'done' ? 'completed-todo' : undefined }"
      :description="todo.id" :content-props="{ class: 'todo-card-body' }">
      <template #title-leading>
        <SCheckbox :model-value="todo.status === 'done'" :control-props="{ 'aria-label': todo.title + ' 已完成' }"
          color="primary" size="sm" @update:model-value="emit('toggle', todo)" />
      </template>
      <div class="inline-group">
        <STag :color="priority[todo.priority].color" variant="soft" size="sm">{{ priority[todo.priority].label }}</STag>
        <STag :color="status[todo.status].color" variant="soft" size="sm">{{ status[todo.status].label }}</STag>
        <time class="muted" :datetime="todo.createdAt">{{ formatCreated(todo.createdAt) }}</time>
      </div>
      <WorkspaceTodoDetails :todo="todo" @preview="emit('preview', $event)" />
      <template #footer>
        <div class="todo-actions">
          <SButton variant="pure" size="sm" @click="emit('edit', todo)">编辑</SButton>
          <SButton variant="pure" size="sm" @click="emit('remove', todo.id)">删除</SButton>
        </div>
      </template>
    </SCard>
  </div>
  <STable v-else :data="todos" :columns="columns" :row-key="(row) => row.id" size="sm" bordered rounded
    :content-props="{ 'aria-label': '工作区待办表格' }" :ui="{ content: 'todo-table' }">
    <template #completedAt="{ row: todo }">
      <SCheckbox :model-value="todo.status === 'done'" :control-props="{ 'aria-label': todo.title + ' 已完成' }"
        color="primary" size="sm" @update:model-value="emit('toggle', todo)" />
    </template>
    <template #title="{ row: todo }">
      <div class="todo-table-task">
        <div class="inline-group">
          <code class="muted">{{ todo.id }}</code>
          <strong :class="{ 'completed-todo': todo.status === 'done' }">{{ todo.title }}</strong>
        </div>
        <WorkspaceTodoDetails :todo="todo" @preview="emit('preview', $event)" />
      </div>
    </template>
    <template #priority="{ row: todo }">
      <STag :color="priority[todo.priority].color" variant="soft" size="sm">{{ priority[todo.priority].label }}</STag>
    </template>
    <template #status="{ row: todo }">
      <STag :color="status[todo.status].color" variant="soft" size="sm">{{ status[todo.status].label }}</STag>
    </template>
    <template #createdAt="{ row: todo }"><time :datetime="todo.createdAt">{{ formatCreated(todo.createdAt) }}</time></template>
    <template #id="{ row: todo }">
      <div class="todo-actions">
        <SButton variant="pure" size="sm" @click="emit('edit', todo)">编辑</SButton>
        <SButton variant="pure" size="sm" @click="emit('remove', todo.id)">删除</SButton>
      </div>
    </template>
  </STable>
</template>

<style scoped>
.todo-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 15rem), 1fr));
  gap: 0.75rem;
}

.todo-grid > * {
  min-inline-size: 0;
  overflow-wrap: anywhere;
}

:deep(.todo-card-body) {
  display: grid;
  align-content: start;
  gap: 0.625rem;
}

.todo-actions {
  display: flex;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: 0.375rem;
  inline-size: 100%;
}

.todo-table-task {
  display: grid;
  gap: 0.375rem;
  overflow-wrap: anywhere;
}

:deep(.todo-table) {
  inline-size: 100%;
  table-layout: fixed;
}

:deep(.todo-table th:nth-child(1)) { inline-size: 3.5rem; }
:deep(.todo-table th:nth-child(3)),
:deep(.todo-table th:nth-child(4)) { inline-size: 5.25rem; }
:deep(.todo-table th:nth-child(5)), :deep(.todo-table th:nth-child(6)) { inline-size: 7rem; }
:deep(.todo-table th) { background: var(--loom-inset); color: var(--loom-detail); }
:deep(.todo-table td) { vertical-align: top; }
:deep(.todo-table) { min-inline-size: 35rem; }
</style>

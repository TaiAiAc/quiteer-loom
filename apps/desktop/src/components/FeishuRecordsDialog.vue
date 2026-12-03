<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { SAlert, SButton, SCheckbox, SDialog, SEmpty, SInput, SLabel, SList, SListItem, SSelect } from '@vean/ui';
import { listFeishuRows, pullWorkspaceSource, writeFeishuRow,
  type FeishuField, type FeishuRow, type FeishuTable, type WorkspaceSourceItem } from '../composables/useShadowBridge';
import type { ConfirmationRequest } from './ConfirmActionDialog.vue';

const props = defineProps<{ source: WorkspaceSourceItem; projectRoot: string }>();
const emit = defineEmits<{ close: []; archived: []; requestConfirm: [request: ConfirmationRequest] }>();
const table = ref<FeishuTable | null>(null);
const busy = ref(false);
const error = ref('');
const message = ref('');
const search = ref('');
const page = ref(0);
const pageSize = 15;
const editing = ref<FeishuRow | 'new' | null>(null);
const changes = ref<Record<string, unknown>>({});
const matches = computed(() => {
  const term = search.value.trim().toLowerCase();
  return (table.value?.rows ?? []).filter(row => !term || row.id.toLowerCase().includes(term)
    || Object.values(row.values).some(v => display(v).toLowerCase().includes(term)));
});
const pages = computed(() => Math.max(1, Math.ceil(matches.value.length / pageSize)));
const visible = computed(() => matches.value.slice(page.value * pageSize, (page.value + 1) * pageSize));
const editable = computed(() => table.value?.fields.filter(f => f.type !== 'readonly'
  && !(f.type === 'cell' && original(f) != null && typeof original(f) === 'object')) ?? []);
watch(search, () => { page.value = 0; });
watch(pages, n => { page.value = Math.min(page.value, n - 1); });

function display(value: unknown): string {
  if (value == null) return '';
  if (Array.isArray(value)) return value.map(display).join('、');
  if (typeof value === 'object') {
    const v = value as Record<string, unknown>;
    return String(v.name ?? v.text ?? v.link ?? JSON.stringify(v));
  }
  return String(value);
}

function original(field: FeishuField) {
  return editing.value && editing.value !== 'new' ? editing.value.values[field.key] : undefined;
}

function valueOf(field: FeishuField) {
  return Object.hasOwn(changes.value, field.key) ? changes.value[field.key] : original(field);
}

function inputValue(field: FeishuField) {
  const value = valueOf(field);
  if (field.type === 'date' && typeof value === 'number') {
    const local = new Date(value);
    return `${local.getFullYear()}-${String(local.getMonth() + 1).padStart(2, '0')}-${String(local.getDate()).padStart(2, '0')}`;
  }
  return display(value);
}

function setValue(field: FeishuField, value: unknown) {
  const before = original(field);
  if (field.type === 'number' || (field.type === 'cell' && typeof before === 'number')) {
    value = value === '' ? null : Number(value);
  } else if (field.type === 'date') {
    value = value ? new Date(`${value}T00:00:00`).getTime() : null;
  } else if (field.type === 'cell' && typeof before === 'boolean' && (value === 'true' || value === 'false')) {
    value = value === 'true';
  }
  changes.value = { ...changes.value, [field.key]: value };
}

function openForm(row: FeishuRow | 'new') {
  editing.value = row;
  changes.value = {};
  error.value = '';
  message.value = '';
}

function saveForm() {
  if (editing.value === 'new') return write('create');
  if (editing.value) return write('update', editing.value);
}

async function refresh() {
  busy.value = true;
  error.value = '';
  try { table.value = await listFeishuRows(props.source.url, props.projectRoot); }
  catch (err) { error.value = String(err); }
  finally { busy.value = false; }
}

async function write(action: 'create' | 'update' | 'delete', row?: FeishuRow) {
  if (busy.value || !table.value) return;
  busy.value = true;
  error.value = '';
  message.value = '';
  try {
    await writeFeishuRow(action, props.source.url, {
      tableId: table.value.id, id: row?.id, stamp: row?.stamp, fields: changes.value,
    }, action === 'delete', props.projectRoot);
  } catch (err) {
    error.value = String(err);
    busy.value = false;
    return;
  }
  editing.value = null;
  changes.value = {};
  message.value = '已写入飞书。';
  // A successful remote mutation must never be replayed to retry local archiving.
  try {
    await pullWorkspaceSource(props.projectRoot, props.source.alias);
    message.value += '新版本已保存。';
    emit('archived');
  } catch (err) {
    error.value = `本地版本保存失败，可通过 CLI 重新拉取。${String(err)}`;
  }
  try { table.value = await listFeishuRows(props.source.url, props.projectRoot); }
  catch (err) { table.value = null; error.value += ` 请刷新表格。${String(err)}`; }
  finally { busy.value = false; }
}

function remove(row: FeishuRow) {
  emit('requestConfirm', {
    title: '删除飞书原表中的记录？',
    message: `将从「${props.source.label}」删除${table.value?.kind === 'sheets' ? `第 ${row.id} 行` : `记录 ${row.id}`}。`,
    confirmLabel: '从飞书删除', danger: true, onConfirm: () => write('delete', row),
  });
}

onMounted(refresh);
</script>

<template>
  <SDialog :open="true" :title="source.label" description="管理飞书原表中的记录" class="feishu-records-popup"
    :ui="{ content: 'field-focus-gutter' }"
    @update:open="open => { if (!open && !busy) emit('close') }">
    <div class="section-stack" :aria-busy="busy">
      <SAlert v-if="error" color="warning" :description="error" title="操作提示" />
      <p v-if="message || busy" role="status">{{ busy ? (message || '正在与飞书同步…') : message }}</p>
      <template v-if="editing">
        <h3>{{ editing === 'new' ? '新增记录' : `编辑记录 ${editing.id}` }}</h3>
        <div v-for="(field, index) in editable" :key="field.key" class="section-stack">
          <SLabel :for="`feishu-field-${index}`">{{ field.label }}</SLabel>
          <SCheckbox v-if="field.type === 'checkbox'" :model-value="Boolean(valueOf(field))" :aria-label="field.label"
            :disabled="busy" @update:model-value="v => setValue(field, v)" />
          <SSelect v-else-if="field.type === 'select' || field.type === 'multi'" :multiple="field.type === 'multi'"
            :model-value="valueOf(field) as string | string[] | undefined"
            :items="(field.options ?? []).map(value => ({ label: value, value }))"
            :trigger-props="{ 'aria-label': field.label }" :disabled="busy" @update:model-value="v => setValue(field, v)" />
          <SInput v-else :model-value="inputValue(field)" :control-props="{ id: `feishu-field-${index}`, 'aria-label': field.label }"
            :type="field.type === 'date' ? 'date' : field.type === 'number' ? 'number' : 'text'" :disabled="busy"
            @update:model-value="v => setValue(field, v)" />
        </div>
        <div class="inline-group">
          <SButton color="primary" :disabled="busy || Object.keys(changes).length === 0"
            @click="saveForm">保存到飞书</SButton>
          <SButton variant="pure" :disabled="busy" @click="editing = null">取消</SButton>
        </div>
      </template>
      <template v-else>
        <div class="inline-group">
          <SInput v-model="search" placeholder="搜索记录内容或编号" :control-props="{ 'aria-label': '搜索飞书记录' }" clearable />
          <SButton size="sm" variant="outline" :disabled="busy" @click="refresh">刷新</SButton>
          <SButton size="sm" color="primary" :disabled="busy || !editable.length" @click="openForm('new')">新增记录</SButton>
        </div>
        <SEmpty v-if="table && !matches.length" description="没有匹配的记录" size="sm" />
        <SList v-else-if="visible.length" size="sm">
          <SListItem v-for="row in visible" :key="row.id">
            <div class="record-row">
              <strong>{{ table?.kind === 'sheets' ? `第 ${row.id} 行` : row.id }}</strong>
              <div class="inline-group">
                <SButton size="sm" variant="pure" :disabled="busy || !editable.length" @click="openForm(row)">编辑</SButton>
                <SButton size="sm" variant="pure" color="destructive" :disabled="busy" @click="remove(row)">删除</SButton>
              </div>
            </div>
            <dl class="record-fields">
              <template v-for="field in table?.fields" :key="field.key">
                <dt>{{ field.label }}</dt><dd>{{ display(row.values[field.key]) || '—' }}</dd>
              </template>
            </dl>
          </SListItem>
        </SList>
        <div v-if="matches.length" class="inline-group">
          <SButton size="sm" variant="pure" :disabled="page === 0" @click="page--">上一页</SButton>
          <span>{{ page + 1 }} / {{ pages }} · 共 {{ matches.length }} 条</span>
          <SButton size="sm" variant="pure" :disabled="page + 1 >= pages" @click="page++">下一页</SButton>
        </div>
      </template>
    </div>
  </SDialog>
</template>

<style scoped>
.record-fields { display: grid; grid-template-columns: minmax(5rem, 1fr) 3fr; gap: .25rem .75rem; margin: .5rem 0; }
.record-fields dt { opacity: .7; }
.record-fields dd { margin: 0; overflow-wrap: anywhere; white-space: pre-wrap; }
</style>

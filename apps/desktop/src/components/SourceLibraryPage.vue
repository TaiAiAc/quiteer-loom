<script setup lang="ts">
import { computed, ref } from 'vue';
import { SAlert, SButton, SButtonIcon, SCard, SDialog, SEmpty, SInput, SLabel, SSelect, STable, STag, type TableColumn } from '@vean/ui';
import DocumentSourceDialog from './DocumentSourceDialog.vue';
import FeishuRecordsDialog from './FeishuRecordsDialog.vue';
import type { ConfirmationRequest } from './ConfirmActionDialog.vue';
import type { SourcePage } from '../modules/source-pages';
import { openWorkspaceSourceLink, type RegisteredWorkspace, type WorkspaceSourceItem, type WorkspaceSourceKind } from '../composables/useShadowBridge';

const props = withDefaults(defineProps<{
  page: SourcePage;
  workspace?: RegisteredWorkspace;
  ready: boolean;
  error: string;
  saveSource: (workspace: RegisteredWorkspace, item: WorkspaceSourceItem, previousAlias?: string) => Promise<void>;
  deleteSource: (workspace: RegisteredWorkspace, alias: string) => Promise<void>;
  showSources?: boolean;
}>(), { showSources: true });
const emit = defineEmits<{
  requestConfirm: [request: ConfirmationRequest];
  notify: [message: string];
  archived: [];
}>();
const selectedAlias = ref('');
const inspectorAlias = ref('');
const sourceKindOptions = computed(() => props.page.kinds.map(value => ({ value, label: sourceKindLabel(value) })));
const sourceFormOpen = ref(false);
const sourceSaving = ref(false);
const sourceSaveError = ref('');
const editingSourceAlias = ref<string | null>(null);
const externalLinkIcon = {
  width: 24,
  height: 24,
  body: '<g fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 3h6v6m0-6L10 14"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/></g>',
};
const sourceDraft = ref<WorkspaceSourceItem>({
  alias: '',
  label: '',
  kind: 'feishu-table',
  pluginId: 'quiteer-plugin-feishu-tables',
  url: '',
  releaseVersion: '',
});

const filteredWorkspaceSources = computed(() =>
  props.workspace?.sources.filter(source => props.page.kinds.includes(source.kind)) ?? []);
const isLanhu = computed(() => props.page.id === 'sources-lanhu');
const isFeishu = computed(() => props.page.id === 'sources-feishu');
const selectedSource = computed(() => filteredWorkspaceSources.value.find(source => source.alias === selectedAlias.value));
const documentInspector = computed(() => filteredWorkspaceSources.value.find(source => source.alias === inspectorAlias.value));
function sourceKindLabel(kind: WorkspaceSourceKind): string {
  if (kind === 'api-doc') return '接口文档';
  if (kind === 'scenario') return '自定义场景';
  if (kind === 'feishu-table') return '飞书资料';
  if (kind === 'lanhu') return '蓝湖原型';
  if (kind === 'mastergo') return 'MasterGo';
  return '自定义';
}

function defaultPluginForKind(kind: WorkspaceSourceKind): string {
  if (kind === 'api-doc' || kind === 'scenario') return 'builtin-document';
  if (kind === 'feishu-table') return 'quiteer-plugin-feishu-tables';
  if (kind === 'lanhu') return 'quiteer-plugin-lanhu';
  if (kind === 'mastergo') return 'quiteer-plugin-mastergo';
  return 'custom-plugin';
}

function openNewSourceForm(): void {
  sourceSaveError.value = '';
  editingSourceAlias.value = null;
  sourceDraft.value = {
    alias: '',
    label: '',
    kind: props.page.kinds[0],
    pluginId: defaultPluginForKind(props.page.kinds[0]),
    url: '',
    releaseVersion: '',
  };
  sourceFormOpen.value = true;
}

function openEditSourceForm(src: WorkspaceSourceItem): void {
  sourceSaveError.value = '';
  editingSourceAlias.value = src.alias;
  sourceDraft.value = { ...src };
  sourceFormOpen.value = true;
}

function closeSourceForm(): void {
  if (!sourceSaving.value) sourceFormOpen.value = false;
}

async function handleOpenSource(source: WorkspaceSourceItem): Promise<void> {
  try {
    await openWorkspaceSourceLink(source.url);
  } catch (error) {
    emit('notify', `打开链接失败：${error instanceof Error ? error.message : String(error)}`);
  }
}

async function handleSaveSource(): Promise<void> {
  const ws = props.workspace;
  if (!ws || sourceSaving.value) return;
  sourceSaveError.value = '';
  const url = sourceDraft.value.url.trim();
  if (!url) {
    sourceSaveError.value = '请填写来源链接';
    return;
  }
  const alias = sourceDraft.value.alias.trim() || `${sourceDraft.value.kind}-${Date.now().toString(36).slice(-4)}`;
  const item: WorkspaceSourceItem = {
    ...sourceDraft.value,
    alias,
    label: sourceDraft.value.label.trim() || alias,
    pluginId: sourceDraft.value.pluginId.trim() || defaultPluginForKind(sourceDraft.value.kind),
    url,
    releaseVersion: sourceDraft.value.releaseVersion.trim() || '未标注版本',
  };
  sourceSaving.value = true;
  try {
    await props.saveSource(ws, item, editingSourceAlias.value ?? undefined);
    sourceFormOpen.value = false;
    emit('notify', `已保存到工作区「${ws.name}」：${item.label}`);
  } catch (error) {
    sourceSaveError.value = error instanceof Error ? error.message : String(error);
  } finally {
    sourceSaving.value = false;
  }
}

async function handleDeleteSource(alias: string): Promise<void> {
  const ws = props.workspace;
  if (!ws) return;
  emit('requestConfirm', {
    title: `删除外部链接「${alias}」？`,
    message: `将从工作区「${ws.name}」的 sources.json 中移除该链接，移除后 Harness 将无法按此别名拉取。`,
    confirmLabel: '确认删除',
    danger: true,
    onConfirm: async () => {
      await props.deleteSource(ws, alias);
      emit('notify', `已移除链接 ${alias}`);
    },
  });
}

const sourceColumns: TableColumn<WorkspaceSourceItem>[] = [
  { accessorKey: 'label', header: '名称' },
  { accessorKey: 'kind', header: '类型' },
  { accessorKey: 'releaseVersion', header: '版本' },
  { accessorKey: 'alias', header: '别名' },
  { accessorKey: 'url', header: '操作', align: 'end' },
];
</script>

<template>
  <section class="page-content">
    <slot />
    <div v-if="showSources && (isLanhu || isFeishu)" class="loom-workspace-heading">
      <h1 v-if="isLanhu">蓝湖原型</h1>
      <SSelect v-if="filteredWorkspaceSources.length" size="sm" :model-value="selectedSource?.alias"
        :items="filteredWorkspaceSources.map(source => ({ label: source.label, value: source.alias }))"
        :placeholder="isLanhu ? '选择原型目录' : '选择飞书表格或文档'"
        :trigger-props="{ 'aria-label': isLanhu ? '选择原型目录' : '选择飞书来源' }"
        @update:model-value="value => selectedAlias = String(value || '')" />
      <SButton v-if="ready && workspace" class="loom-primary-action" size="sm" @click="openNewSourceForm">+ 添加链接</SButton>
    </div>
    <FeishuRecordsDialog v-if="showSources && isFeishu && selectedSource && workspace" :key="selectedSource.url"
      :source="selectedSource" :project-root="workspace.path" @close="selectedAlias = ''"
      @request-confirm="emit('requestConfirm', $event)" @archived="emit('archived')" />
    <DocumentSourceDialog v-if="isLanhu && selectedSource && workspace" :key="workspace.path + selectedSource.alias + selectedSource.url"
      inline :project-root="workspace.path" :source="selectedSource" @close="selectedAlias = ''"
      @request-confirm="emit('requestConfirm', $event)" />

    <SCard v-if="showSources" class="loom-source-list" :scrollable="false" :header-props="{ class: 'panel-heading' }">
      <template #header>
        <div>
          <h2 class="panel-title">已登记链接 ({{ filteredWorkspaceSources.length }})</h2>
          <div v-if="workspace" class="muted">{{ workspace.name }} · {{ workspace.path }}</div>
        </div>
        <SButton
          v-if="ready && workspace && !isLanhu && !isFeishu"
          color="primary"
          size="sm"
          @click="openNewSourceForm"
        >+ 添加链接</SButton>
      </template>

      <SAlert v-if="error" color="destructive" :description="error" role="alert" />
      <p v-else-if="!ready" class="muted" role="status">读取工作区资料中…</p>
      <SEmpty
        v-else-if="!workspace"
        size="sm"
        description="请选择当前工作区。新工作区可在「工作区 → 工作区配置」中添加。"
      />
      <div v-else class="section-stack">
        <SEmpty v-if="filteredWorkspaceSources.length === 0" size="sm" description="该工作区下暂无对应链接，点右上角「+ 添加链接」录入" />
        <STable v-else :data="filteredWorkspaceSources" :columns="sourceColumns" :row-key="(row) => row.alias"
          size="sm" bordered rounded :content-props="{ 'aria-label': '工作区可用来源' }" :ui="{ content: 'source-table' }">
          <template #label="{ row: src }">
            <strong class="source-ellipsis" :title="src.label">{{ src.label }}</strong>
          </template>
          <template #kind="{ row: src }">
            <STag color="primary" variant="soft" size="sm">{{ sourceKindLabel(src.kind) }}</STag>
          </template>
          <template #releaseVersion="{ row: src }">
            <span class="source-ellipsis" :title="src.releaseVersion">{{ src.releaseVersion }}</span>
          </template>
          <template #alias="{ row: src }">
            <code class="muted source-ellipsis" :title="src.alias">{{ src.alias }}</code>
          </template>
          <template #url="{ row: src }">
            <div class="source-actions">
              <SButton v-if="src.kind === 'api-doc' || src.kind === 'scenario' || src.kind === 'lanhu'" size="sm" variant="outline"
                @click="src.kind === 'lanhu' ? selectedAlias = src.alias : inspectorAlias = src.alias">试读 / 登录</SButton>
              <SButton v-if="src.kind === 'feishu-table' && workspace" variant="outline" size="sm"
                @click="selectedAlias = src.alias">查看 / 管理</SButton>
              <SButtonIcon :icon="externalLinkIcon" variant="outline" size="sm"
                :aria-label="`打开来源「${src.label}」`" title="在浏览器中打开" @click="handleOpenSource(src)" />
              <SButton variant="pure" size="sm" @click="openEditSourceForm(src)">编辑</SButton>
              <SButton variant="pure" size="sm" @click="handleDeleteSource(src.alias)">删除</SButton>
            </div>
          </template>
        </STable>
      </div>
    </SCard>

    <DocumentSourceDialog v-if="documentInspector && workspace" :key="workspace.path + documentInspector.alias"
      :project-root="workspace.path" :source="documentInspector"
      @close="inspectorAlias = ''"
      @request-confirm="emit('requestConfirm', $event)" />

    <SDialog :open="sourceFormOpen" class="source-popup" :ui="{ content: 'field-focus-gutter' }"
      :title="editingSourceAlias === null ? '添加来源链接' : '编辑来源链接'"
      :description="workspace ? '工作区：' + workspace.name : undefined"
      @update:open="open => { if (!open) closeSourceForm() }">
      <form id="workspace-source-form" class="section-stack" :aria-busy="sourceSaving" @submit.prevent="handleSaveSource">
        <SAlert v-if="sourceSaveError" color="destructive" variant="soft" :description="sourceSaveError" role="alert" />
        <div class="inline-group">
          <SLabel for="source-kind">来源类型</SLabel>
          <STag v-if="editingSourceAlias || page.kinds.length === 1" size="sm">{{ sourceKindLabel(sourceDraft.kind) }}</STag>
          <SSelect v-else id="source-kind" v-model="sourceDraft.kind" :items="sourceKindOptions" :disabled="sourceSaving"
            @update:model-value="kind => sourceDraft.pluginId = defaultPluginForKind(kind as WorkspaceSourceKind)" />
        </div>
        <div class="source-form-field">
          <SLabel for="source-label">链接名称</SLabel>
          <SInput id="source-label" v-model="sourceDraft.label" :disabled="sourceSaving" />
        </div>
        <div class="source-form-field">
          <SLabel for="source-url">来源链接</SLabel>
          <SInput id="source-url" v-model="sourceDraft.url" :disabled="sourceSaving"
            :placeholder="sourceDraft.kind === 'feishu-table' ? '粘贴飞书表格或知识库文档的完整链接' : '粘贴完整链接'" />
        </div>
        <div v-if="sourceDraft.kind === 'scenario' || sourceDraft.kind === 'api-doc' || sourceDraft.kind === 'lanhu'" class="source-form-field">
          <SLabel for="source-purpose">什么时候用它</SLabel>
          <SInput id="source-purpose" v-model="sourceDraft.purpose" :disabled="sourceSaving" placeholder="例如：退款流程、审核期限和页面规则" />
        </div>
        <div class="source-form-meta">
          <div class="source-form-field">
            <SLabel for="source-version">业务版本（选填）</SLabel>
            <SInput id="source-version" v-model="sourceDraft.releaseVersion" :disabled="sourceSaving" />
          </div>
          <div class="source-form-field">
            <SLabel for="source-alias">短别名（选填）</SLabel>
            <SInput id="source-alias" v-model="sourceDraft.alias" :disabled="sourceSaving" />
          </div>
        </div>
      </form>
      <template #footer>
        <SButton variant="ghost" size="sm" :disabled="sourceSaving" @click="closeSourceForm">取消</SButton>
        <SButton color="primary" size="sm" type="submit" form="workspace-source-form" :disabled="sourceSaving">
          {{ sourceSaving ? '保存中…' : '保存链接' }}
        </SButton>
      </template>
    </SDialog>
  </section>
</template>

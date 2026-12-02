<script setup lang="ts">
import Image from '@tiptap/extension-image';
import Placeholder from '@tiptap/extension-placeholder';
import TaskItem from '@tiptap/extension-task-item';
import TaskList from '@tiptap/extension-task-list';
import StarterKit from '@tiptap/starter-kit';
import { EditorContent, useEditor } from '@tiptap/vue-3';
import { SButton, SCard, SDialog, SInput, SLabel, SSegment, STag, SToolbar, SToolbarButton } from '@vean/ui';
import { computed, ref, watch } from 'vue';
import type { ConfirmationRequest } from './ConfirmActionDialog.vue';
import { todoAttachmentPreview, type TodoAttachmentItem, type TodoAttachmentUpload, type WorkspaceTodoItem } from '../composables/useShadowBridge';
import TodoImagePreview from './TodoImagePreview.vue';

export interface TodoDraftPayload {
  title: string;
  contentHtml: string;
  note: string;
  priority: 'high' | 'normal';
  status: 'pending' | 'in-progress' | 'done';
  attachments: Array<TodoAttachmentUpload & { previewUrl: string }>;
  savedAt?: string;
}

export interface TodoSubmission {
  id?: string;
  title: string;
  note: string;
  contentHtml: string;
  priority: 'high' | 'normal';
  status: 'pending' | 'in-progress' | 'done';
  attachments: TodoAttachmentUpload[];
  keepAttachmentIds?: string[];
}

const props = defineProps<{
  open: boolean;
  editingTodo?: WorkspaceTodoItem | null;
  draftKey: string;
  save: (payload: TodoSubmission) => Promise<boolean>;
}>();

const emit = defineEmits<{
  close: [];
  draftChange: [hasDraft: boolean];
  previewImage: [src: string];
  requestConfirm: [request: ConfirmationRequest];
}>();

const title = ref('');
const priority = ref<'high' | 'normal'>('normal');
const status = ref<'pending' | 'in-progress' | 'done'>('pending');
const attachments = ref<Array<TodoAttachmentUpload & { previewUrl: string }>>([]);
const savedAttachments = ref<TodoAttachmentItem[]>([]);
const images = computed(() => [
  ...savedAttachments.value.map(file => ({ file, src: todoAttachmentPreview(file) })),
  ...attachments.value.map(file => ({ file, src: file.previewUrl })),
]);
const draftSavedText = ref('');
const saving = ref(false);
const fileInputRef = ref<HTMLInputElement | null>(null);
const priorityItems = [
  { value: 'high', label: 'P1 高优' },
  { value: 'normal', label: 'P2 普通' },
];
const statusItems = [
  { value: 'pending', label: '待处理' },
  { value: 'in-progress', label: '进行中' },
  { value: 'done', label: '已完成' },
];

function addImageFiles(files: FileList | File[]): void {
  Array.from(files).forEach((file) => {
    if (!file.type.startsWith('image/')) return;
    const reader = new FileReader();
    reader.addEventListener('load', () => {
      const dataUrl = String(reader.result || '');
      if (!dataUrl) return;
      attachments.value.push({
        name: file.name || `screenshot-${Date.now()}.png`,
        mimeType: file.type || 'image/png',
        dataBase64: dataUrl,
        previewUrl: dataUrl,
      });
      persistDraft();
    }, { once: true });
    reader.readAsDataURL(file);
  });
}

const editor = useEditor({
  content: '',
  extensions: [
    StarterKit.configure({
      heading: { levels: [2, 3] },
    }),
    TaskList,
    TaskItem.configure({ nested: true }),
    Image.configure({ inline: false, allowBase64: true }),
    Placeholder.configure({
      placeholder: '写下任务说明，或粘贴截图…',
    }),
  ],
  editorProps: {
    attributes: {
      class: 'tiptap-prosemirror',
      role: 'textbox',
      'aria-label': '待办正文',
      'aria-multiline': 'true',
    },
    handleKeyDown(_view, event) {
      if (event.key !== 'Escape' || event.isComposing) return false;
      event.preventDefault();
      event.stopPropagation();
      handleSaveDraftAndClose();
      return true;
    },
    handlePaste(_view, event) {
      const items = event.clipboardData?.items;
      if (!items) return false;
      const imgs: File[] = [];
      for (const item of Array.from(items)) {
        if (item.type.startsWith('image/')) {
          const f = item.getAsFile();
          if (f) imgs.push(f);
        }
      }
      if (imgs.length > 0) {
        event.preventDefault();
        addImageFiles(imgs);
        return true;
      }
      return false;
    },
    handleDrop(_view, event) {
      const files = event.dataTransfer?.files;
      if (!files || files.length === 0) return false;
      const imgs = Array.from(files).filter((f) => f.type.startsWith('image/'));
      if (imgs.length > 0) {
        event.preventDefault();
        addImageFiles(imgs);
        return true;
      }
      return false;
    },
  },
  onUpdate() {
    persistDraft();
  },
});

function persistDraft(): void {
  if (props.editingTodo) return;
  const html = editor.value?.getHTML() ?? '';
  const plain = editor.value?.getText().trim() ?? '';
  const empty = !title.value.trim() && editor.value?.isEmpty !== false && attachments.value.length === 0;
  if (empty) {
    localStorage.removeItem(props.draftKey);
    draftSavedText.value = '';
    emit('draftChange', false);
    return;
  }
  const payload: TodoDraftPayload = {
    title: title.value,
    contentHtml: html,
    note: plain,
    priority: priority.value,
    status: status.value,
    attachments: attachments.value,
    savedAt: new Date().toLocaleTimeString(),
  };
  try {
    localStorage.setItem(props.draftKey, JSON.stringify(payload));
    draftSavedText.value = `草稿已自动保存 ${payload.savedAt}`;
    emit('draftChange', true);
  } catch {
    draftSavedText.value = '草稿保存失败，请提交待办或减少附件后重试。';
  }
}

function clearDraft(): void {
  title.value = '';
  priority.value = 'normal';
  status.value = 'pending';
  attachments.value = [];
  savedAttachments.value = [];
  editor.value?.commands.setContent('');
  localStorage.removeItem(props.draftKey);
  draftSavedText.value = '';
  emit('draftChange', false);
}

function hydrateModal(): void {
  if (props.editingTodo) {
    title.value = props.editingTodo.title;
    priority.value = props.editingTodo.priority;
    status.value = props.editingTodo.status;
    savedAttachments.value = [...(props.editingTodo.attachments ?? [])];
    attachments.value = [];
    editor.value?.commands.setContent(props.editingTodo.contentHtml || props.editingTodo.note || '');
    draftSavedText.value = '';
    return;
  }
  savedAttachments.value = [];
  try {
    const raw = localStorage.getItem(props.draftKey);
    if (raw) {
      const saved = JSON.parse(raw) as TodoDraftPayload;
      title.value = saved.title || '';
      priority.value = saved.priority || 'normal';
      status.value = saved.status || 'pending';
      attachments.value = Array.isArray(saved.attachments) ? saved.attachments : [];
      editor.value?.commands.setContent(saved.contentHtml || saved.note || '');
      draftSavedText.value = saved.savedAt ? `已恢复草稿 (${saved.savedAt})` : '已恢复草稿';
      return;
    }
  } catch {
    // ignore malformed draft
  }
  clearDraft();
}

watch(
  () => [props.open, props.editingTodo?.id, editor.value] as const,
  ([isOpen]) => {
    if (isOpen) hydrateModal();
  },
  { immediate: true },
);

watch([title, priority, status], () => {
  if (props.open && !props.editingTodo) persistDraft();
});

async function handleSubmit(): Promise<void> {
  if (!title.value.trim() || saving.value || !editor.value) return;
  const html = editor.value?.getHTML() ?? '';
  const plain = editor.value?.getText().trim() ?? '';
  const payload: TodoSubmission = {
    id: props.editingTodo?.id,
    title: title.value.trim(),
    note: plain,
    contentHtml: editor.value?.isEmpty ? '' : html,
    priority: priority.value,
    status: status.value,
    attachments: attachments.value.map((a) => ({
      name: a.name,
      mimeType: a.mimeType,
      dataBase64: a.dataBase64,
    })),
    keepAttachmentIds: savedAttachments.value.length !== (props.editingTodo?.attachments?.length ?? 0)
      ? savedAttachments.value.map(file => file.id) : undefined,
  };
  const draftKey = props.draftKey;
  saving.value = true;
  try {
    if (!await props.save(payload) || props.draftKey !== draftKey || props.editingTodo?.id !== payload.id) return;
    if (!props.editingTodo) clearDraft();
    emit('close');
  } finally {
    saving.value = false;
  }
}

function handleSaveDraftAndClose(): void {
  persistDraft();
  emit('close');
}

function handleFilePick(ev: Event): void {
  const input = ev.target as HTMLInputElement;
  if (input.files?.length) {
    addImageFiles(input.files);
    input.value = '';
  }
}

function handleShortcut(event: KeyboardEvent): void {
  if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
    event.preventDefault();
    handleSubmit();
  }
}

function requestClearDraft(): void {
  emit('requestConfirm', {
    title: '清空待办草稿？',
    message: '草稿中的标题、说明和附件将被清除。',
    confirmLabel: '清空草稿',
    danger: true,
    onConfirm: clearDraft,
  });
}

function requestRemoveAttachment(attachment: TodoAttachmentItem | TodoAttachmentUpload): void {
  emit('requestConfirm', {
    title: '移除附件？',
    message: attachment.name || '截图',
    confirmLabel: '移除附件',
    danger: true,
    onConfirm: () => {
      if ('id' in attachment) {
        savedAttachments.value = savedAttachments.value.filter(item => item.id !== attachment.id);
      } else {
        attachments.value = attachments.value.filter(item => item !== attachment);
      }
      persistDraft();
    },
  });
}
</script>

<template>
  <SDialog
    :open="open"
    :title="editingTodo ? '编辑 ' + editingTodo.id : '新建工作区待办'"
    :description="draftSavedText || undefined"
    :popup-props="{ onKeydown: handleShortcut }"
    :ui="{ content: 'field-focus-gutter' }"
    class="composer-popup"
    @update:open="(next) => { if (!next) handleSaveDraftAndClose() }"
  >
    <div class="composer-fields">
      <div class="composer-field">
        <SLabel for="todo-title">标题</SLabel>
        <SInput
          v-model="title"
          size="md"
          placeholder="输入待办标题"
          :control-props="{ id: 'todo-title', 'aria-label': '待办标题', autofocus: true }"
        />
      </div>

      <div class="composer-field">
        <span class="composer-label">正文</span>
        <SCard class="composer-editor" size="sm" split :scrollable="false">
          <template #header>
            <SToolbar v-if="editor" class="composer-toolbar" size="sm" aria-label="正文编辑工具">
              <div class="composer-tool-group" role="group" aria-label="格式">
                <SToolbarButton
                  :aria-pressed="editor.isActive('heading', { level: 2 })"
                  aria-label="二级标题"
                  title="二级标题"
                  @click="editor.chain().focus().toggleHeading({ level: 2 }).run()"
                >H2</SToolbarButton>
                <SToolbarButton
                  :aria-pressed="editor.isActive('bold')"
                  aria-label="加粗"
                  title="加粗"
                  @click="editor.chain().focus().toggleBold().run()"
                ><strong>B</strong></SToolbarButton>
                <SToolbarButton
                  :aria-pressed="editor.isActive('italic')"
                  aria-label="斜体"
                  title="斜体"
                  @click="editor.chain().focus().toggleItalic().run()"
                ><em>I</em></SToolbarButton>
                <SToolbarButton
                  :aria-pressed="editor.isActive('strike')"
                  aria-label="删除线"
                  title="删除线"
                  @click="editor.chain().focus().toggleStrike().run()"
                ><s>S</s></SToolbarButton>
                <SToolbarButton
                  :aria-pressed="editor.isActive('code')"
                  aria-label="行内代码"
                  title="行内代码"
                  @click="editor.chain().focus().toggleCode().run()"
                >&lt;/&gt;</SToolbarButton>
                <SToolbarButton
                  :aria-pressed="editor.isActive('codeBlock')"
                  aria-label="代码块"
                  title="代码块"
                  @click="editor.chain().focus().toggleCodeBlock().run()"
                >代码块</SToolbarButton>
                <SToolbarButton
                  :aria-pressed="editor.isActive('bulletList')"
                  aria-label="无序列表"
                  title="无序列表"
                  @click="editor.chain().focus().toggleBulletList().run()"
                >• 列表</SToolbarButton>
                <SToolbarButton
                  :aria-pressed="editor.isActive('taskList')"
                  aria-label="任务清单"
                  title="任务清单"
                  @click="editor.chain().focus().toggleTaskList().run()"
                >☑ 清单</SToolbarButton>
                <SToolbarButton
                  :aria-pressed="editor.isActive('blockquote')"
                  aria-label="引用"
                  title="引用"
                  @click="editor.chain().focus().toggleBlockquote().run()"
                >❝ 引用</SToolbarButton>
              </div>
              <div class="composer-tool-group" role="group" aria-label="附件与编辑历史">
                <SToolbarButton aria-label="撤销" title="撤销" @click="editor.chain().focus().undo().run()">↶</SToolbarButton>
                <SToolbarButton aria-label="重做" title="重做" @click="editor.chain().focus().redo().run()">↷</SToolbarButton>
                <SToolbarButton @click="fileInputRef?.click()">上传图片</SToolbarButton>
              </div>
            </SToolbar>
            <input ref="fileInputRef" type="file" accept="image/*" multiple hidden @change="handleFilePick" />
          </template>
          <EditorContent :editor="editor" />
          <div v-if="images.length" class="attachment-list" aria-label="图片附件">
            <div v-for="({ file, src }, index) in images" :key="'id' in file ? file.id : 'upload-' + index" class="attachment-item">
              <TodoImagePreview :src="src" :name="file.name || '截图'" @preview="emit('previewImage', $event)" />
              <div class="inline-group">
                <STag variant="soft" size="xs">{{ file.name || '截图' }}</STag>
                <SButton variant="pure" size="xs" :aria-label="'移除 ' + (file.name || '截图')"
                  @click="requestRemoveAttachment(file)">移除</SButton>
              </div>
            </div>
          </div>
        </SCard>
      </div>
    </div>

    <template #footer>
      <div class="composer-footer">
        <div class="inline-group">
          <SSegment
            :model-value="priority"
            :items="priorityItems"
            :list-props="{ 'aria-label': '优先级' }"
            size="sm"
            @update:model-value="(value) => { if (value === 'high' || value === 'normal') priority = value }"
          />
          <SSegment
            v-if="editingTodo"
            :model-value="status"
            :items="statusItems"
            :list-props="{ 'aria-label': '状态' }"
            size="sm"
            @update:model-value="(value) => { if (value === 'pending' || value === 'in-progress' || value === 'done') status = value }"
          />
        </div>
        <div class="inline-group">
          <SButton v-if="!editingTodo && draftSavedText" variant="pure" size="sm" @click="requestClearDraft">
            清空草稿
          </SButton>
          <SButton v-if="!editingTodo" variant="pure" size="sm" @click="handleSaveDraftAndClose">
            存为草稿
          </SButton>
          <SButton
            color="primary"
            size="sm"
            title="Ctrl+Enter / Cmd+Enter 快速提交"
            :disabled="!title.trim() || saving || !editor"
            @click="handleSubmit"
          >
            {{ editingTodo ? '保存修改' : '创建待办' }}
          </SButton>
        </div>
      </div>
    </template>
  </SDialog>
</template>

<style scoped>
.composer-field {
  display: grid;
  gap: 0.375rem;
  min-inline-size: 0;
}

.composer-label {
  font-weight: 500;
}

.composer-editor:has(.tiptap-prosemirror:focus) {
  outline: 2px solid hsl(var(--ring));
  outline-offset: 1px;
}

.composer-editor :deep(.tiptap-prosemirror) {
  outline: none;
  min-block-size: clamp(8rem, 28dvh, 16rem);
  font-size: 0.875rem;
}

.composer-editor:has(.attachment-list) :deep(.tiptap-prosemirror) {
  min-block-size: 3rem;
}

.composer-toolbar {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 0.375rem 0.75rem;
  inline-size: 100%;
  block-size: auto;
  padding: 0;
  border: 0;
  box-shadow: none;
}

.composer-tool-group {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.25rem;
}

.composer-toolbar :deep([aria-pressed='true']) {
  color: hsl(var(--foreground));
  background: hsl(var(--primary) / 0.18);
}
</style>

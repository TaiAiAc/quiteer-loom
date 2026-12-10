<script setup lang="ts">
import Image from '@tiptap/extension-image';
import Placeholder from '@tiptap/extension-placeholder';
import TaskItem from '@tiptap/extension-task-item';
import TaskList from '@tiptap/extension-task-list';
import StarterKit from '@tiptap/starter-kit';
import { EditorContent, useEditor } from '@tiptap/vue-3';
import { SButton, SCard, SDialog, SInput, SLabel, SSegment, STag, SToolbar, SToolbarButton } from '@vean/ui';
import type { Editor } from '@tiptap/core';
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import type { ConfirmationRequest } from './ConfirmActionDialog.vue';
import { todoAttachmentPreview, type TodoAttachmentItem, type TodoAttachmentUpload, type WorkspaceTodoItem } from '../composables/useShadowBridge';
import TodoImagePreview from './TodoImagePreview.vue';

export interface TodoDraftPayload {
  creationKey?: string;
  title: string;
  contentHtml: string;
  note: string;
  priority: 'high' | 'normal';
  status: 'pending' | 'in-progress' | 'done';
  attachments: TodoAttachmentUpload[];
  savedAt?: string;
}

export interface TodoSubmission {
  creationKey: string;
  expectedRevision: number | undefined;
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
  saveError?: string;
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
let opener: HTMLElement | null = null;
watch(() => props.open, open => {
  if (open && document.activeElement instanceof HTMLElement) opener = document.activeElement;
}, { flush: 'sync', immediate: true });
function restoreOpener(event: Event) {
  if (opener?.isConnected) {
    event.preventDefault();
    opener.focus();
  }
}

const priorityItems = [
  { value: 'high', label: 'P1 高优' },
  { value: 'normal', label: 'P2 普通' },
];
const statusItems = [
  { value: 'pending', label: '待处理' },
  { value: 'in-progress', label: '进行中' },
  { value: 'done', label: '已完成' },
];

const draftError = ref('');
const pendingImages = ref(0);


let editorSession = 0;
let creationKey = '';

function newCreationKey(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
}

function addImageFiles(files: FileList | File[]): void {
  const session = editorSession;
  Array.from(files).forEach((file) => {
    if (!file.type.startsWith('image/')) return;
    const reader = new FileReader();
    ++pendingImages.value;
    reader.onloadend = () => {
      if (session !== editorSession) return;
      --pendingImages.value;
      persistDraft();
    };
    reader.onload = () => {
      const dataUrl = String(reader.result || '');
      if (!dataUrl || session !== editorSession || !props.open) return;
      attachments.value.push({
        name: file.name || `screenshot-${Date.now()}.png`,
        mimeType: file.type || 'image/png',
        dataBase64: dataUrl,
        previewUrl: dataUrl,
      });
    };
    reader.readAsDataURL(file);
  });
}

// WebKit may insert a document-scoped blob URL directly into contenteditable.
const inlineReads = new Set<string>();
const failedInlineReads = new Set<string>();
const inlineImageError = ref('');
function captureInlineImages(instance: Editor): void {
  const sources = new Set<string>();
  instance.state.doc.descendants(node => {
    if (node.type.name === 'image' && String(node.attrs.src).startsWith('blob:')) sources.add(node.attrs.src);
  });
  for (const src of failedInlineReads) if (!sources.has(src)) failedInlineReads.delete(src);
  inlineImageError.value = failedInlineReads.size ? '正文图片无法保存，请移除后重新粘贴或上传。' : '';
  const session = editorSession;
  for (const src of sources) {
    if (inlineReads.has(src) || failedInlineReads.has(src)) continue;
    inlineReads.add(src);
    ++pendingImages.value;
    void (async () => {
      try {
        const response = await fetch(src);
        if (!response.ok) throw new Error('无法读取剪贴板图片');
        const blob = await response.blob();
        if (!blob.type.startsWith('image/')) throw new Error('剪贴板数据不是图片');
        const data = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result));
          reader.onerror = () => reject(reader.error);
          reader.readAsDataURL(blob);
        });
        if (session !== editorSession) return;
        const tr = instance.state.tr;
        instance.state.doc.descendants((node, pos) => {
          if (node.type.name === 'image' && node.attrs.src === src) {
            tr.setNodeMarkup(pos, undefined, { ...node.attrs, src: data });
          }
        });
        if (tr.docChanged) instance.view.dispatch(tr.setMeta('addToHistory', false));
      } catch {
        if (session === editorSession) failedInlineReads.add(src);
      } finally {
        if (session === editorSession) {
          inlineReads.delete(src);
          --pendingImages.value;
          captureInlineImages(instance);
          persistDraft();
        }
      }
    })();
  }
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
      placeholder: '输入详细说明，支持 Markdown 快捷键（- 列表、> 引用、``` 代码块），或直接 Ctrl/Cmd+V 粘贴截图...',
    }),
  ],
  editorProps: {
    attributes: {
      class: 'tiptap-prosemirror',
      role: 'textbox',
      'aria-label': '待办正文',
      'aria-multiline': 'true',
    },
    handleKeyDown(view, event) {
      if (event.key !== 'Escape' || view.composing || event.isComposing) return false;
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
  onUpdate({ editor }) {
    captureInlineImages(editor);
    persistDraft();
  },
});

function persistDraft(): boolean {
  if (!props.open || props.editingTodo) return true;
  const html = editor.value?.getHTML() ?? '';
  const plain = editor.value?.getText().trim() ?? '';
  if (pendingImages.value || inlineImageError.value) return false;
  const empty = !title.value.trim() && !plain && attachments.value.length === 0 && !html.includes('<img ');
  try {
    if (empty) {
      localStorage.removeItem(props.draftKey);
      draftSavedText.value = '';
      emit('draftChange', false);
    } else {
      const payload: TodoDraftPayload = {
        creationKey,
        title: title.value, contentHtml: html, note: plain, priority: priority.value, status: status.value,
        attachments: attachments.value.map(({ name, mimeType, dataBase64 }) => ({ name, mimeType, dataBase64 })),
        savedAt: new Date().toLocaleTimeString(),
      };
      localStorage.setItem(props.draftKey, JSON.stringify(payload));
      draftSavedText.value = `草稿已自动保存 ${payload.savedAt}`;
      emit('draftChange', true);
    }
    draftError.value = '';
    return true;
  } catch {
    draftSavedText.value = '';
    draftError.value = '本次草稿未保存，已有草稿会保留。请移除部分图片后重试，或复制当前文字。';
    return false;
  }
}

function clearDraft(): void {
  creationKey = newCreationKey();
  draftError.value = '';
  title.value = '';
  priority.value = 'normal';
  status.value = 'pending';
  attachments.value = [];
  editor.value?.commands.setContent('');
  localStorage.removeItem(props.draftKey);
  draftSavedText.value = '';
  emit('draftChange', false);
}

function hydrateModal(): void {
  savedAttachments.value = [];
  draftError.value = '';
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
  try {
    const raw = localStorage.getItem(props.draftKey);
    if (raw) {
      const saved = JSON.parse(raw) as TodoDraftPayload;
      creationKey = saved.creationKey ?? newCreationKey();
      title.value = saved.title || '';
      priority.value = saved.priority || 'normal';
      status.value = saved.status || 'pending';
      attachments.value = Array.isArray(saved.attachments)
        ? saved.attachments.map(a => ({ ...a, previewUrl: a.dataBase64 })) : [];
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
  () => [props.open, props.editingTodo?.id, props.draftKey, editor.value] as const,
  ([isOpen]) => {
    ++editorSession;
    pendingImages.value = 0;
    inlineReads.clear();
    failedInlineReads.clear();
    inlineImageError.value = '';
    if (isOpen) {
      hydrateModal();
      if (editor.value) captureInlineImages(editor.value);
    }
  },
  { immediate: true },
);

watch([title, priority, status], () => {
  if (props.open && !props.editingTodo) persistDraft();
});

async function handleSubmit(): Promise<void> {
  if (!title.value.trim() || saving.value || pendingImages.value || inlineImageError.value || !editor.value) return;
  const html = editor.value?.getHTML() ?? '';
  const plain = editor.value?.getText().trim() ?? '';
  const payload: TodoSubmission = {
    creationKey,
    expectedRevision: props.editingTodo?.revision,
    id: props.editingTodo?.id,
    title: title.value.trim(),
    note: plain,
    contentHtml: editor.value?.isEmpty && !html.includes('<img ') ? '' : html,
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
  if (saving.value || pendingImages.value || !persistDraft()) return;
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
onBeforeUnmount(() => {
  ++editorSession;
  editor.value?.destroy();
});
</script>

<template>
  <SDialog
    @close-auto-focus="restoreOpener"
    :open="open"
    :title="editingTodo ? '编辑 ' + editingTodo.id : '新建工作区待办'"
    :description="draftSavedText || undefined"
    :popup-props="{ onKeydown: handleShortcut }"
    :ui="{ content: 'field-focus-gutter' }"
    class="composer-popup loom-dialog"
    @update:open="(next) => { if (!next) handleSaveDraftAndClose() }"
  >
    <div class="composer-fields">
      <p v-if="saveError || draftError || inlineImageError" role="alert">{{ saveError || draftError || inlineImageError }}</p>
      <div class="composer-field">
        <SLabel for="todo-title">标题</SLabel>
        <SInput
          v-model="title"
          size="md"
          placeholder="输入待办标题"
          :control-props="{ id: 'todo-title', 'aria-label': '待办标题', autofocus: true }"
        />
      </div>

      <div class="composer-priority">
        <div class="composer-field">
          <span class="composer-label">优先级</span>
          <SSegment :model-value="priority" :items="priorityItems" :list-props="{ 'aria-label': '优先级' }" size="sm"
            @update:model-value="value => { if (value === 'high' || value === 'normal') priority = value }" />
        </div>
        <div v-if="editingTodo" class="composer-field">
          <span class="composer-label">状态</span>
          <SSegment :model-value="status" :items="statusItems" :list-props="{ 'aria-label': '状态' }" size="sm"
            @update:model-value="value => { if (value === 'pending' || value === 'in-progress' || value === 'done') status = value }" />
        </div>
      </div>
      <div class="composer-field">
        <span class="composer-label">详细描述</span>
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
                <SToolbarButton title="支持 Ctrl+V 粘贴截图" @click="fileInputRef?.click()">添加图片</SToolbarButton>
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
        <span class="muted">支持粘贴截图 · Ctrl+Enter 保存</span>
        <div class="inline-group">
          <SButton v-if="!editingTodo && draftSavedText" variant="pure" size="sm" @click="requestClearDraft">
            清空草稿
          </SButton>
          <SButton v-if="!editingTodo" variant="pure" size="sm" @click="handleSaveDraftAndClose">
            存为草稿
          </SButton>
          <SButton v-else variant="outline" size="sm" :disabled="saving" @click="handleSaveDraftAndClose">取消</SButton>
          <SButton
            class="loom-primary-action"
            size="sm"
            title="Ctrl+Enter / Cmd+Enter 快速提交"
            :disabled="!title.trim() || saving || !!pendingImages || !!inlineImageError || !editor"
            @click="handleSubmit"
          >
            {{ editingTodo ? '保存修改' : '保存待办' }}
          </SButton>
        </div>
      </div>
    </template>
  </SDialog>
</template>

<style scoped>
.composer-priority { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 15rem), 1fr)); gap: 1rem; }
.attachment-list .attachment-item {
  display: flex;
  align-items: center;
  padding: .35rem .6rem;
  border: 1px solid var(--loom-line);
  border-radius: 6px;
  background: var(--loom-inset);
}
.attachment-item :deep(.attachment-preview img) { inline-size: 3rem; block-size: 2rem; object-fit: cover; }
.attachment-item > .inline-group { justify-content: space-between; flex: 1; min-inline-size: 0; }
.composer-field {
  display: grid;
  gap: 0.375rem;
  min-inline-size: 0;
}

.composer-field :deep(#todo-title),
.composer-editor :deep(.tiptap-prosemirror) {
  color: hsl(var(--foreground));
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

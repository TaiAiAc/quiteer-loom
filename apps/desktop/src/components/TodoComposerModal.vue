<script setup lang="ts">
import Image from '@tiptap/extension-image';
import Placeholder from '@tiptap/extension-placeholder';
import TaskItem from '@tiptap/extension-task-item';
import TaskList from '@tiptap/extension-task-list';
import StarterKit from '@tiptap/starter-kit';
import { EditorContent, useEditor } from '@tiptap/vue-3';
import { SButton, SCard, SDialog, SInput, SSegment, STag, SToggle } from '@vean/ui';
import { ref, watch } from 'vue';
import type { ConfirmationRequest } from './ConfirmActionDialog.vue';
import type { TodoAttachmentUpload, WorkspaceTodoItem } from '../composables/useShadowBridge';

export interface TodoDraftPayload {
  title: string;
  contentHtml: string;
  note: string;
  priority: 'high' | 'normal';
  status: 'pending' | 'in-progress' | 'done';
  attachments: Array<TodoAttachmentUpload & { previewUrl: string }>;
  savedAt?: string;
}

const props = defineProps<{
  open: boolean;
  editingTodo?: WorkspaceTodoItem | null;
  draftKey: string;
}>();

const emit = defineEmits<{
  close: [];
  submit: [
    payload: {
      id?: string;
      title: string;
      note?: string;
      contentHtml?: string;
      priority: 'high' | 'normal';
      status: 'pending' | 'in-progress' | 'done';
      attachments?: TodoAttachmentUpload[];
    },
  ];
  draftChange: [hasDraft: boolean];
  previewImage: [src: string];
  requestConfirm: [request: ConfirmationRequest];
}>();

const title = ref('');
const priority = ref<'high' | 'normal'>('normal');
const status = ref<'pending' | 'in-progress' | 'done'>('pending');
const attachments = ref<Array<TodoAttachmentUpload & { previewUrl: string }>>([]);
const draftSavedText = ref('');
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
      placeholder: '输入详细说明，支持 Markdown 快捷键（- 列表、> 引用、``` 代码块），或直接 Ctrl/Cmd+V 粘贴截图...',
    }),
  ],
  editorProps: {
    attributes: {
      class: 'tiptap-prosemirror',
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
  const empty = !title.value.trim() && !plain && attachments.value.length === 0;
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
    // ignore storage quota errors
  }
}

function clearDraft(): void {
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
  if (props.editingTodo) {
    title.value = props.editingTodo.title;
    priority.value = props.editingTodo.priority;
    status.value = props.editingTodo.status;
    attachments.value = (props.editingTodo.attachments ?? [])
      .filter((a) => Boolean(a.previewUrl))
      .map((a) => ({
        name: a.name,
        mimeType: a.mimeType,
        dataBase64: a.previewUrl ?? '',
        previewUrl: a.previewUrl ?? '',
      }));
    editor.value?.commands.setContent(props.editingTodo.contentHtml || props.editingTodo.note || '');
    draftSavedText.value = '';
    return;
  }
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

function handleSubmit(): void {
  if (!title.value.trim()) return;
  const html = editor.value?.getHTML() ?? '';
  const plain = editor.value?.getText().trim() ?? '';
  emit('submit', {
    id: props.editingTodo?.id,
    title: title.value.trim(),
    note: plain || undefined,
    contentHtml: plain ? html : undefined,
    priority: priority.value,
    status: status.value,
    attachments: attachments.value.map((a) => ({
      name: a.name,
      mimeType: a.mimeType,
      dataBase64: a.dataBase64,
    })),
  });
  if (!props.editingTodo) {
    clearDraft();
  }
  emit('close');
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

function requestRemoveAttachment(index: number): void {
  const attachment = attachments.value[index];
  emit('requestConfirm', {
    title: '移除附件？',
    message: attachment.name || '截图',
    confirmLabel: '移除附件',
    danger: true,
    onConfirm: () => {
      attachments.value = attachments.value.filter(item => item !== attachment);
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
    class="composer-popup"
    @update:open="(next) => { if (!next) handleSaveDraftAndClose() }"
  >
    <div class="composer-fields">
      <SInput
        v-model="title"
        size="md"
        placeholder="输入待办标题"
        :control-props="{ 'aria-label': '待办标题', autofocus: true }"
      />

      <SCard size="sm" split :scrollable="false">
        <template #header>
          <div v-if="editor" class="inline-group" role="group" aria-label="富文本格式">
            <SToggle
              size="sm"
              color="primary"
              :model-value="editor.isActive('heading', { level: 2 })"
              aria-label="二级标题"
              title="二级标题"
              @update:model-value="editor.chain().focus().toggleHeading({ level: 2 }).run()"
            >H2</SToggle>
            <SToggle
              size="sm"
              color="primary"
              :model-value="editor.isActive('bold')"
              aria-label="加粗"
              title="加粗"
              @update:model-value="editor.chain().focus().toggleBold().run()"
            ><strong>B</strong></SToggle>
            <SToggle
              size="sm"
              color="primary"
              :model-value="editor.isActive('italic')"
              aria-label="斜体"
              title="斜体"
              @update:model-value="editor.chain().focus().toggleItalic().run()"
            ><em>I</em></SToggle>
            <SToggle
              size="sm"
              color="primary"
              :model-value="editor.isActive('strike')"
              aria-label="删除线"
              title="删除线"
              @update:model-value="editor.chain().focus().toggleStrike().run()"
            ><s>S</s></SToggle>
            <SToggle
              size="sm"
              color="primary"
              :model-value="editor.isActive('code')"
              aria-label="行内代码"
              title="行内代码"
              @update:model-value="editor.chain().focus().toggleCode().run()"
            >&lt;/&gt;</SToggle>
            <SToggle
              size="sm"
              color="primary"
              :model-value="editor.isActive('codeBlock')"
              aria-label="代码块"
              title="代码块"
              @update:model-value="editor.chain().focus().toggleCodeBlock().run()"
            >代码块</SToggle>
            <SToggle
              size="sm"
              color="primary"
              :model-value="editor.isActive('bulletList')"
              aria-label="无序列表"
              title="无序列表"
              @update:model-value="editor.chain().focus().toggleBulletList().run()"
            >• 列表</SToggle>
            <SToggle
              size="sm"
              color="primary"
              :model-value="editor.isActive('taskList')"
              aria-label="任务清单"
              title="任务清单"
              @update:model-value="editor.chain().focus().toggleTaskList().run()"
            >☑ 清单</SToggle>
            <SToggle
              size="sm"
              color="primary"
              :model-value="editor.isActive('blockquote')"
              aria-label="引用"
              title="引用"
              @update:model-value="editor.chain().focus().toggleBlockquote().run()"
            >❝ 引用</SToggle>
            <SButton variant="pure" size="sm" @click="fileInputRef?.click()">上传图片</SButton>
            <input ref="fileInputRef" type="file" accept="image/*" multiple hidden @change="handleFilePick" />
            <SButton variant="pure" size="sm" aria-label="撤销" @click="editor.chain().focus().undo().run()">↶</SButton>
            <SButton variant="pure" size="sm" aria-label="重做" @click="editor.chain().focus().redo().run()">↷</SButton>
          </div>
        </template>
        <EditorContent :editor="editor" />
      </SCard>

      <div v-if="attachments.length" class="attachment-list">
        <div v-for="(att, idx) in attachments" :key="idx" class="attachment-item">
          <SButton
            class="attachment-preview"
            variant="outline"
            :aria-label="'预览 ' + (att.name || '截图')"
            @click="emit('previewImage', att.previewUrl)"
          >
            <img :src="att.previewUrl" alt="" />
          </SButton>
          <div class="inline-group">
            <STag variant="soft" size="xs">{{ att.name || '截图' }}</STag>
            <SButton
              variant="pure"
              size="xs"
              :aria-label="'移除 ' + (att.name || '截图')"
              @click="requestRemoveAttachment(idx)"
            >移除</SButton>
          </div>
        </div>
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
            :disabled="!title.trim()"
            @click="handleSubmit"
          >
            {{ editingTodo ? '保存修改' : '创建待办' }}
          </SButton>
        </div>
      </div>
    </template>
  </SDialog>
</template>

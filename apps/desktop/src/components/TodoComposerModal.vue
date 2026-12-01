<script setup lang="ts">
import Image from '@tiptap/extension-image';
import Placeholder from '@tiptap/extension-placeholder';
import TaskItem from '@tiptap/extension-task-item';
import TaskList from '@tiptap/extension-task-list';
import StarterKit from '@tiptap/starter-kit';
import { EditorContent, useEditor } from '@tiptap/vue-3';
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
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
}>();

const title = ref('');
const priority = ref<'high' | 'normal'>('normal');
const status = ref<'pending' | 'in-progress' | 'done'>('pending');
const attachments = ref<Array<TodoAttachmentUpload & { previewUrl: string }>>([]);
const draftSavedText = ref('');
const fileInputRef = ref<HTMLInputElement | null>(null);

function addImageFiles(files: FileList | File[]): void {
  Array.from(files).forEach((file) => {
    if (!file.type.startsWith('image/')) return;
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result || '');
      if (!dataUrl) return;
      attachments.value.push({
        name: file.name || `screenshot-${Date.now()}.png`,
        mimeType: file.type || 'image/png',
        dataBase64: dataUrl,
        previewUrl: dataUrl,
      });
      persistDraft();
    };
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
  () => [props.open, props.editingTodo?.id],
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

function onKeydown(ev: KeyboardEvent): void {
  if (!props.open) return;
  if (ev.key === 'Escape') {
    handleSaveDraftAndClose();
  } else if ((ev.metaKey || ev.ctrlKey) && ev.key === 'Enter') {
    ev.preventDefault();
    handleSubmit();
  }
}

onMounted(() => window.addEventListener('keydown', onKeydown));
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown);
  editor.value?.destroy();
});
</script>

<template>
  <Teleport to="body">
    <div v-if="open" class="todo-modal-mask" @click.self="handleSaveDraftAndClose">
      <div class="todo-modal-dialog" role="dialog" aria-modal="true">
        <div class="todo-modal-head">
          <div class="todo-modal-title-tag">
            <span class="pill pill-green">{{ editingTodo ? `编辑 ${editingTodo.id}` : '新建工作区待办' }}</span>
            <span v-if="draftSavedText" class="draft-status">{{ draftSavedText }}</span>
          </div>
          <button class="modal-close-btn" type="button" title="关闭 (ESC)" aria-label="关闭" @click="handleSaveDraftAndClose">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>

        <input
          v-model="title"
          class="todo-modal-title-input"
          placeholder="输入待办标题（例如：修复设置页低分辨率下弹窗层级遮挡）"
          autofocus
        />

        <div v-if="editor" class="tiptap-toolbar">
          <button
            class="tb-btn"
            :class="{ active: editor.isActive('heading', { level: 2 }) }"
            type="button"
            title="二级标题"
            @click="editor.chain().focus().toggleHeading({ level: 2 }).run()"
          >
            H2
          </button>
          <button
            class="tb-btn"
            :class="{ active: editor.isActive('bold') }"
            type="button"
            title="加粗 (Ctrl+B)"
            @click="editor.chain().focus().toggleBold().run()"
          >
            <b>B</b>
          </button>
          <button
            class="tb-btn"
            :class="{ active: editor.isActive('italic') }"
            type="button"
            title="斜体"
            @click="editor.chain().focus().toggleItalic().run()"
          >
            <i>I</i>
          </button>
          <button
            class="tb-btn"
            :class="{ active: editor.isActive('strike') }"
            type="button"
            title="删除线"
            @click="editor.chain().focus().toggleStrike().run()"
          >
            <s>S</s>
          </button>
          <span class="tb-sep" />
          <button
            class="tb-btn"
            :class="{ active: editor.isActive('code') }"
            type="button"
            title="行内代码"
            @click="editor.chain().focus().toggleCode().run()"
          >
            &lt;/&gt;
          </button>
          <button
            class="tb-btn"
            :class="{ active: editor.isActive('codeBlock') }"
            type="button"
            title="代码块"
            @click="editor.chain().focus().toggleCodeBlock().run()"
          >
            代码块
          </button>
          <button
            class="tb-btn"
            :class="{ active: editor.isActive('bulletList') }"
            type="button"
            title="无序列表"
            @click="editor.chain().focus().toggleBulletList().run()"
          >
            • 列表
          </button>
          <button
            class="tb-btn"
            :class="{ active: editor.isActive('taskList') }"
            type="button"
            title="任务清单"
            @click="editor.chain().focus().toggleTaskList().run()"
          >
            ☑ 清单
          </button>
          <button
            class="tb-btn"
            :class="{ active: editor.isActive('blockquote') }"
            type="button"
            title="引用"
            @click="editor.chain().focus().toggleBlockquote().run()"
          >
            ❝ 引用
          </button>
          <span class="tb-sep" />
          <button class="tb-btn" type="button" title="插入图片" @click="fileInputRef?.click()">
            🖼 传图
          </button>
          <input ref="fileInputRef" type="file" accept="image/*" multiple style="display: none" @change="handleFilePick" />
          <button class="tb-btn" type="button" title="撤销" @click="editor.chain().focus().undo().run()">↶</button>
          <button class="tb-btn" type="button" title="重做" @click="editor.chain().focus().redo().run()">↷</button>
        </div>

        <div class="tiptap-body">
          <EditorContent :editor="editor" />
        </div>

        <div v-if="attachments.length > 0" class="att-strip modal-att-strip">
          <div v-for="(att, idx) in attachments" :key="idx" class="att-thumb">
            <img :src="att.previewUrl" :alt="att.name" @click="emit('previewImage', att.previewUrl)" />
            <button class="att-rm" type="button" @click="attachments.splice(idx, 1); persistDraft()">×</button>
          </div>
        </div>

        <div class="todo-modal-foot">
          <div class="modal-meta-controls">
            <div class="seg-group" aria-label="优先级">
              <button
                class="seg-btn"
                :class="{ active: priority === 'high' }"
                type="button"
                @click="priority = 'high'"
              >
                P1 高优
              </button>
              <button
                class="seg-btn"
                :class="{ active: priority === 'normal' }"
                type="button"
                @click="priority = 'normal'"
              >
                P2 普通
              </button>
            </div>
            <div v-if="editingTodo" class="seg-group" aria-label="状态">
              <button class="seg-btn" :class="{ active: status === 'pending' }" type="button" @click="status = 'pending'">待处理</button>
              <button class="seg-btn" :class="{ active: status === 'in-progress' }" type="button" @click="status = 'in-progress'">进行中</button>
              <button class="seg-btn" :class="{ active: status === 'done' }" type="button" @click="status = 'done'">已完成</button>
            </div>
          </div>

          <div class="header-actions">
            <button v-if="!editingTodo && draftSavedText" class="btn btn-sm" type="button" @click="clearDraft">
              清空草稿
            </button>
            <button v-if="!editingTodo" class="btn btn-sm" type="button" @click="handleSaveDraftAndClose">
              存为草稿
            </button>
            <button
              class="btn btn-primary"
              type="button"
              title="Ctrl+Enter / Cmd+Enter 快速提交"
              :disabled="!title.trim()"
              @click="handleSubmit"
            >
              {{ editingTodo ? '保存修改' : '创建待办' }}
            </button>
          </div>
        </div>
      </div>
    </div>
  </Teleport>
</template>

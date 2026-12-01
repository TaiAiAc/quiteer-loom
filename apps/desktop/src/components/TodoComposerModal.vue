<script setup lang="ts">
import ModalLayer from './ModalLayer.vue';
import Image from '@tiptap/extension-image';
import Placeholder from '@tiptap/extension-placeholder';
import TaskItem from '@tiptap/extension-task-item';
import TaskList from '@tiptap/extension-task-list';
import StarterKit from '@tiptap/starter-kit';
import type { Editor } from '@tiptap/core';
import { EditorContent, useEditor } from '@tiptap/vue-3';
import { onBeforeUnmount, ref, watch } from 'vue';
import type { TodoAttachmentItem, TodoAttachmentUpload, WorkspaceTodoItem } from '../composables/useShadowBridge';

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

const props = defineProps<{
  open: boolean;
  saving: boolean;
  saveError?: string;
  editingTodo?: WorkspaceTodoItem | null;
  draftKey: string;
}>();

const emit = defineEmits<{
  close: [];
  submit: [
    payload: {
      creationKey: string;
      keepAttachmentIds?: string[];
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
const savedAttachments = ref<TodoAttachmentItem[]>([]);
const draftSavedText = ref('');
const draftError = ref('');
const pendingImages = ref(0);
const fileInputRef = ref<HTMLInputElement | null>(null);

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
  () => [props.open, props.editingTodo?.id],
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

function handleSubmit(): void {
  if (props.saving || pendingImages.value || inlineImageError.value || !title.value.trim()) return;
  const html = editor.value?.getHTML() ?? '';
  const plain = editor.value?.getText().trim() ?? '';
  emit('submit', {
    creationKey,
    keepAttachmentIds: props.editingTodo ? savedAttachments.value.map(a => a.id) : undefined,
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
  });
}

function handleSaveDraftAndClose(): void {
  if (props.saving || pendingImages.value || !persistDraft()) return;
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
  if ((ev.metaKey || ev.ctrlKey) && ev.key === 'Enter') {
    ev.preventDefault();
    handleSubmit();
  }
}

onBeforeUnmount(() => {
  ++editorSession;
  editor.value?.destroy();
});
</script>

<template>
  <Teleport to="body">
    <ModalLayer v-if="open" class="todo-modal-mask" :aria-label="editingTodo ? '编辑待办' : '新建待办'" @dismiss="handleSaveDraftAndClose" @keydown="onKeydown">
      <div class="todo-modal-dialog" :inert="saving" :aria-busy="saving">
        <div class="todo-modal-head">
          <div class="todo-modal-title-tag">
            <span class="pill pill-green">{{ editingTodo ? `编辑 ${editingTodo.id}` : '新建工作区待办' }}</span>
            <span v-if="draftSavedText" class="draft-status">{{ draftSavedText }}</span>
          </div>
          <button class="btn btn-sm" type="button" @click="handleSaveDraftAndClose">ESC 关闭</button>
        </div>

        <input
          v-model="title"
          class="todo-modal-title-input" aria-label="待办标题" name="todo-title"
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

        <div v-if="savedAttachments.length || attachments.length" class="att-strip modal-att-strip">
          <div v-for="(att, idx) in savedAttachments" :key="'saved-' + idx" class="att-thumb">
            <button v-if="att.previewUrl" class="preview-thumb" type="button" :aria-label="'预览 ' + att.name" @click="emit('previewImage', att.previewUrl)">
              <img :src="att.previewUrl" :alt="att.name" width="72" height="54" />
            </button>
            <span v-else class="att-path-chip" :title="att.path">{{ att.name }} · 预览不可用</span>
            <button class="att-rm" type="button" :aria-label="'移除附件 ' + att.name" @click="savedAttachments.splice(idx, 1)">×</button>
          </div>
          <div v-for="(att, idx) in attachments" :key="idx" class="att-thumb">
            <button class="preview-thumb" type="button" :aria-label="'预览 ' + att.name" @click="emit('previewImage', att.previewUrl)">
              <img :src="att.previewUrl" :alt="att.name" width="72" height="54" />
            </button>
            <button class="att-rm" type="button" :aria-label="'移除附件 ' + att.name" @click="attachments.splice(idx, 1); persistDraft()">×</button>
          </div>
        </div>

        <p v-if="inlineImageError" role="alert">{{ inlineImageError }}</p>
        <p v-if="draftError" role="alert">{{ draftError }}</p>
        <p v-if="saveError" role="alert">{{ saveError }}</p>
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
            <button v-if="!editingTodo" class="btn btn-sm" type="button" :disabled="!!pendingImages" @click="handleSaveDraftAndClose">
              存为草稿
            </button>
            <button
              class="btn btn-primary"
              type="button"
              :disabled="saving || !!pendingImages || !!inlineImageError || !title.trim()"
              @click="handleSubmit"
            >
              {{ editingTodo ? '保存修改' : '创建待办 (⌘↵)' }}
            </button>
          </div>
        </div>
      </div>
    </ModalLayer>
  </Teleport>
</template>

<script setup lang="ts">
import { todoAttachmentPreview, type WorkspaceTodoItem } from '../composables/useShadowBridge';
import TodoImagePreview from './TodoImagePreview.vue';

defineProps<{ todo: WorkspaceTodoItem }>();
const emit = defineEmits<{ preview: [src: string] }>();
</script>

<template>
  <div v-if="todo.contentHtml || todo.note || todo.attachments?.length" class="todo-details">
    <div v-if="todo.contentHtml" class="todo-rich-body" v-html="todo.contentHtml" />
    <div v-else-if="todo.note" class="todo-rich-body">{{ todo.note }}</div>
    <div v-if="todo.attachments?.length" class="attachment-list">
      <TodoImagePreview v-for="attachment in todo.attachments" :key="attachment.id"
        :src="todoAttachmentPreview(attachment)" :name="attachment.name || '截图'"
        @preview="emit('preview', $event)" />
    </div>
  </div>
</template>

<style scoped>
.todo-details {
  display: grid;
  gap: 0.5rem;
}
</style>

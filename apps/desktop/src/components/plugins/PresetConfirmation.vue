<script setup lang="ts">
import { SButton } from '@vean/ui';
defineProps<{ closing: readonly { name: string }[]; busy: boolean }>();
const emit = defineEmits<{ confirm: [append: boolean]; cancel: [] }>();
</script>
<template>
  <div class="inline-group" role="group" aria-label="确认应用岗位预设" @keydown.esc.prevent.stop="emit('cancel')">
    <span>覆盖将关闭：{{ closing.map(plugin => plugin.name).join('、') }}。仅追加会保留现有插件。</span>
    <SButton size="sm" :disabled="busy" @click="emit('confirm', false)">覆盖</SButton>
    <SButton size="sm" :disabled="busy" @click="emit('confirm', true)">仅追加</SButton>
    <SButton size="sm" variant="ghost" @click="emit('cancel')">取消</SButton>
  </div>
</template>

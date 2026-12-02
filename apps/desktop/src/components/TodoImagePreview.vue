<script setup lang="ts">
import { SButton, STag } from '@vean/ui';
import { ref } from 'vue';

defineProps<{ src?: string; name: string }>();
const emit = defineEmits<{ preview: [src: string] }>();
const failedSrc = ref('');
</script>

<template>
  <SButton v-if="src && src !== failedSrc" variant="outline" class="attachment-preview"
    :aria-label="'预览 ' + name" @click="emit('preview', src)">
    <img :src="src" :alt="name" loading="lazy" @error="failedSrc = src" />
  </SButton>
  <STag v-else variant="soft">{{ name }} · 无法预览</STag>
</template>

<script setup lang="ts">
import { SEmpty } from '@vean/ui';

defineProps<{ description: string }>();
</script>

<template>
  <div class="desktop-pane-empty">
    <SEmpty class="desktop-pane-empty-card" size="sm" :description="description" />
  </div>
</template>

<style scoped>
.desktop-pane-empty {
  display: grid;
  align-content: center;
  align-content: safe center;
  min-block-size: 100%;
}

.desktop-pane-empty-card {
  padding: 0.75rem 1rem;
  text-align: center;
  overflow-wrap: anywhere;
}
</style>

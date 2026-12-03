<script setup lang="ts">
defineProps<{ title: string; description?: string }>();
</script>

<template>
  <div :key="title" class="page-heading">
    <h1 class="page-title" :title="title">{{ title }}</h1>
    <p v-if="description" class="page-description" :title="description">{{ description }}</p>
  </div>
</template>

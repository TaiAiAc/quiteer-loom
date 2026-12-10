<script setup lang="ts">
defineProps<{ items: { label: string; value: string | number; note?: string }[]; label: string }>();
</script>

<template>
  <dl class="loom-metrics" :aria-label="label">
    <div v-for="item in items" :key="item.label">
      <dt>{{ item.label }}</dt>
      <dd>{{ item.value }}</dd>
      <small v-if="item.note">{{ item.note }}</small>
    </div>
  </dl>
</template>

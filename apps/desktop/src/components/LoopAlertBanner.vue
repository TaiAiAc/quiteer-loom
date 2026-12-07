<script setup lang="ts">
import type { LoopAlert } from '@shadow/protocol';
import { SAlert, SButton, STag } from '@vean/ui';
import { computed, reactive, ref, useId, watch } from 'vue';

const props = defineProps<{ alerts: LoopAlert[] }>();
const listId = useId();
const expanded = ref(false);
const expandedMessages = reactive(new Set<string>());
const callers = computed(() => [...new Set(props.alerts.map(alert => alert.lastCaller))].join('、'));
const maxRepeat = computed(() => props.alerts.reduce((max, alert) => Math.max(max, alert.repeatCount), 0));
const rows = computed(() => props.alerts.map(alert => {
  const segments = alert.file.split(/[\\/]/);
  return {
    alert,
    key: JSON.stringify([alert.lastCaller, alert.code, alert.message, alert.affectedFileCount === undefined ? alert.file : null]),
    pathTail: segments.length > 2 ? `…/${segments.slice(-2).join('/')}` : alert.file,
  };
}));

watch(rows, (currentRows) => {
  const currentKeys = new Set(currentRows.map(row => row.key));
  for (const key of expandedMessages) {
    if (!currentKeys.has(key)) expandedMessages.delete(key);
  }
});

function toggleMessage(key: string) {
  if (expandedMessages.has(key)) expandedMessages.delete(key);
  else expandedMessages.add(key);
}
</script>

<template>
  <SAlert class="loop-alert" color="destructive" variant="soft" size="sm">
    <div class="loop-summary">
      <strong>死循环预警</strong>
      <span class="loop-callers" :title="callers">{{ callers }}</span>
      <span>{{ alerts.length }} 项 · 最高 ×{{ maxRepeat }}</span>
      <SButton size="xs" variant="pure" :aria-expanded="expanded" :aria-controls="listId" @click="expanded = !expanded">
        {{ expanded ? '收起' : '展开详情' }}
      </SButton>
    </div>

    <ul v-show="expanded" :id="listId" class="loop-details" aria-label="死循环预警详情" tabindex="0">
      <li v-for="({ alert, key, pathTail }, index) in rows" :key="key" class="loop-row">
        <div class="loop-metadata">
          <STag size="xs" variant="soft" color="secondary">{{ alert.lastCaller }}</STag>
          <STag size="xs" variant="soft" color="secondary">{{ alert.code }}</STag>
          <STag size="xs" variant="soft" color="destructive">×{{ alert.repeatCount }}</STag>
          <STag size="xs" variant="soft" color="secondary">{{ alert.affectedFileCount ?? 1 }} 个文件</STag>
          <code class="loop-path" :title="alert.file"><bdi dir="ltr">{{ pathTail }}</bdi></code>
        </div>
        <SButton
          class="loop-message-toggle" size="sm" variant="ghost" color="secondary"
          :aria-expanded="expandedMessages.has(key)"
          :aria-describedby="`${listId}-message-${index}`"
          :aria-label="`${expandedMessages.has(key) ? '收起' : '展开'} ${alert.code} 错误正文`"
          @click="toggleMessage(key)"
        >
          <span :id="`${listId}-message-${index}`" class="loop-message" :class="{ 'loop-message-clamped': !expandedMessages.has(key) }">{{ alert.message }}</span>
        </SButton>
      </li>
    </ul>
  </SAlert>
</template>

<style scoped>
.loop-alert :deep([data-vean-alert-content]) {
  min-inline-size: 0;
}

.loop-summary {
  display: grid;
  grid-template-columns: auto minmax(0, auto) auto 1fr;
  align-items: center;
  gap: 0.375rem;
  white-space: nowrap;
  color: hsl(var(--foreground));
}

.loop-summary > :last-child {
  justify-self: end;
}

.loop-callers,
.loop-path {
  min-inline-size: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.loop-details {
  max-height: 220px;
  overflow-y: auto;
  overscroll-behavior-y: contain;
  margin: 0.375rem 0 0;
  padding: 0 0.25rem;
  list-style: none;
  color: hsl(var(--foreground));
}

.loop-row {
  padding-block: 0.375rem;
  border-block-start: 1px solid hsl(var(--border));
}

.loop-metadata {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.25rem;
}

.loop-path {
  flex: 1 1 9rem;
  direction: rtl;
  text-align: left;
}

.loop-message-toggle {
  display: flex;
  justify-content: flex-start;
  inline-size: 100%;
  min-inline-size: 0;
  block-size: auto;
  margin-block-start: 0.125rem;
  text-align: start;
}

.loop-message {
  min-inline-size: 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.loop-message-clamped {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 1;
  overflow: hidden;
}
</style>

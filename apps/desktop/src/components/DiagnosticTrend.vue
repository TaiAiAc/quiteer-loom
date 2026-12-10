<script setup lang="ts">
import { computed } from 'vue';
import type { ConvergencePoint } from '@shadow/protocol';
import { formatTime } from '../modules/telemetry-display';

const props = defineProps<{ history: ConvergencePoint[]; compact?: boolean }>();
const samples = computed(() => (props.compact ? props.history.slice(-20) : props.history)
  .slice().sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp)));
const points = computed(() => {
  const first = Date.parse(samples.value[0]?.timestamp ?? '');
  const last = Date.parse(samples.value.at(-1)?.timestamp ?? '');
  const maximum = Math.max(1, ...samples.value.map(point => Math.max(point.errorCount, point.warningCount)));
  return samples.value.map(point => ({
    x: first === last ? 316 : 4 + 312 * (Date.parse(point.timestamp) - first) / (last - first),
    errorY: 58 - 52 * point.errorCount / maximum,
    warningY: 58 - 52 * point.warningCount / maximum,
    label: formatTime(point.timestamp) + ' · ' + point.errorCount + ' 个错误 · ' + point.warningCount + ' 个警告',
    id: point.timestamp,
  }));
});
const errors = computed(() => points.value.map(point => point.x + ',' + point.errorY).join(' '));
const warnings = computed(() => points.value.map(point => point.x + ',' + point.warningY).join(' '));
</script>

<template>
  <figure class="trend" :class="{ 'trend-compact': compact }">
    <svg viewBox="0 0 320 62" preserveAspectRatio="none" role="img" aria-label="错误与警告数量趋势">
      <path v-if="!compact" d="M4 6h312M4 19h312M4 32h312M4 45h312M4 58h312M4 6v52M82 6v52M160 6v52M238 6v52M316 6v52"
        fill="none" stroke="var(--loom-line)" stroke-width="1" vector-effect="non-scaling-stroke" />
      <polyline :points="warnings" fill="none" stroke="#b88630" stroke-width="1.5" vector-effect="non-scaling-stroke" />
      <polyline :points="errors" fill="none" stroke="#e85a65" stroke-width="1.75" vector-effect="non-scaling-stroke" />
      <g v-for="(point, index) in points" :key="point.id + ':' + index">
        <title>{{ point.label }}</title>
        <circle :cx="point.x" :cy="point.warningY" r="1.2" fill="#b88630" />
        <circle :cx="point.x" :cy="point.errorY" r="1.25" fill="#e85a65" />
      </g>
    </svg>
    <figcaption>
      <span v-if="samples.length > 1">{{ formatTime(samples[0].timestamp) }} – {{ formatTime(samples.at(-1)!.timestamp) }} · </span>
      {{ samples.length }} 次诊断
    </figcaption>
  </figure>
</template>

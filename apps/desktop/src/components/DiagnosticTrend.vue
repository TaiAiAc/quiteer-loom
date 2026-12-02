<script setup lang="ts">
import { computed } from 'vue';
import type { ConvergencePoint } from '@shadow/protocol';
import { formatTime } from '../modules/telemetry-display';

const props = defineProps<{ history: ConvergencePoint[]; compact?: boolean }>();
const samples = computed(() => props.compact ? props.history.slice(-20) : props.history);
const maximum = computed(() => Math.max(1, ...samples.value.map(point => point.errorCount)));
const flat = computed(() => samples.value.every(point => point.errorCount === samples.value[0]?.errorCount));
const points = computed(() => samples.value.map((point, i, entries) => ({
  x: entries.length === 1 ? 80 : 2 + 156 * i / (entries.length - 1),
  y: flat.value ? 25 : 46 - 42 * point.errorCount / maximum.value,
  label: formatTime(point.timestamp) + ' · ' + point.errorCount + ' 个错误 · ' + point.warningCount + ' 个警告',
})));
const line = computed(() => points.value.map(p => p.x + ',' + p.y).join(' '));
</script>

<template>
  <figure class="trend" :class="{ 'trend-compact': compact }">
    <svg viewBox="0 0 160 50" preserveAspectRatio="none" role="img" aria-label="错误数量随诊断次数的变化">
      <title>{{ samples.map(point => point.errorCount).join(' → ') }}</title>
      <polygon v-if="!flat" :points="`2,50 ${line} 158,50`" fill="currentColor" opacity=".12" />
      <polyline :points="line" fill="none" stroke="currentColor" stroke-width="2" vector-effect="non-scaling-stroke" />
      <circle v-for="(point, index) in points" :key="index" :cx="point.x" :cy="point.y" r="1" fill="currentColor">
        <title>{{ point.label }}</title>
      </circle>
    </svg>
    <figcaption>最近 {{ samples.length }} 次诊断{{ flat ? ' · 均为 ' + samples[0]?.errorCount + ' 个错误' : '' }}</figcaption>
  </figure>
</template>

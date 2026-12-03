<script setup lang="ts">
import { SCard } from '@vean/ui';
import type { TelemetrySnapshot } from '@shadow/protocol';
import { callerDisplayName, formatTokens } from '../modules/telemetry-display';

defineProps<{ telemetry: TelemetrySnapshot; detailed?: boolean }>();
</script>

<template>
  <SCard aria-label="Agent 用量">
    <dl class="usage-metrics">
      <div><dt>累计 Agent 调用</dt><dd>{{ telemetry.totalCalls.toLocaleString() }} <small>次</small></dd></div>
      <div><dt>平均响应时间</dt><dd>{{ telemetry.avgLatencyMs.toLocaleString() }} <small>ms</small></dd></div>
      <div><dt>累计节省上下文</dt><dd :title="telemetry.totalTokensSaved.toLocaleString()">{{ formatTokens(telemetry.totalTokensSaved) }} <small>Tokens</small></dd></div>
    </dl>
    <template v-if="detailed && Object.keys(telemetry.byCaller).length" #footer>
      <small class="supporting">{{ Object.entries(telemetry.byCaller).map(([agent, calls]) => callerDisplayName(agent) + ' ' + calls + ' 次').join(' · ') }}</small>
    </template>
  </SCard>
</template>

<script setup lang="ts">
import type { TelemetrySnapshot } from '@shadow/protocol';
import { SAlert, SButton, SCard, SEmpty, SList, SListItem, STag } from '@vean/ui';
import type { BranchOverlapEntry, FileLockEntry } from '../composables/useShadowBridge';
import ActivityFeed from './ActivityFeed.vue';
import AgentUsage from './AgentUsage.vue';
import DiagnosticTrend from './DiagnosticTrend.vue';

defineProps<{ projectRoot: string; telemetry: TelemetrySnapshot | null; fileLocks: FileLockEntry[]; branchOverlaps: BranchOverlapEntry[]; overlapWarnings: string[] }>();
const emit = defineEmits<{ refreshActivity: []; refreshLocks: []; unlock: [file?: string, all?: boolean] }>();
</script>

<template>
  <section class="page-content">
    <SAlert
      v-if="telemetry?.loopAlerts.length"
      color="destructive"
      variant="soft"
      title="死循环预警 · 检测到 Agent 在同一错误上连续打转"
    >
      <div v-for="a in telemetry.loopAlerts" :key="`${a.file}-${a.code}`" class="tip-body">
        <strong>{{ a.lastCaller }}</strong> 在 <code>{{ a.file }}</code> [{{ a.code }}] 已连续重复 <strong>{{ a.repeatCount }} 次</strong>：{{ a.message }}
      </div>
    </SAlert>

    <SAlert v-else-if="telemetry?.acceptanceReady" color="success" variant="soft" title="诊断已清零，可以验收" />

    <AgentUsage v-if="telemetry" :telemetry="telemetry" detailed />

    <SCard v-if="telemetry?.convergenceHistory.length" title="错误收敛趋势" title-as="h2">
      <DiagnosticTrend :history="telemetry.convergenceHistory" />
    </SCard>

    <ActivityFeed :key="projectRoot" :project-root="projectRoot" :events="telemetry?.recentEvents ?? []"
      @refresh-activity="emit('refreshActivity')" />
    <SCard :scrollable="false" :header-props="{ class: 'panel-heading' }">
      <template #header>
        <div>
          <h2 class="panel-title">跨会话文件锁</h2>
          <div class="muted">单目录多开会话时自动持有 10 分钟文件租约，其他会话试图改同一文件将被 <code>shadow-check guard</code> 以退出码 2 拦截。</div>
        </div>
        <div class="inline-group">
          <SButton variant="pure" size="sm" @click="emit('refreshLocks')">刷新锁表</SButton>
          <SButton v-if="fileLocks.length > 0" variant="pure" size="sm" @click="emit('unlock', undefined, true)">全部解锁</SButton>
        </div>
      </template>
      <SEmpty v-if="fileLocks.length === 0" size="sm" description="当前没有活跃文件锁" />
      <SList v-else size="sm" class="record-list">
        <SListItem v-for="lk in fileLocks" :key="lk.file">
          <div class="record-row">
            <div class="grow-field">
              <div class="inline-group">
                <STag color="primary" variant="soft" size="sm">{{ lk.caller }}:{{ lk.sessionId }}</STag>
                <strong class="mono">{{ lk.file }}</strong>
              </div>
            </div>
            <SButton variant="pure" size="sm" @click="emit('unlock', lk.file, false)">强制解锁</SButton>
          </div>
        </SListItem>
      </SList>
    </SCard>

    <SCard :scrollable="false" :header-props="{ class: 'panel-heading' }" v-if="branchOverlaps.length || overlapWarnings.length">
      <template #header>
        <h2 class="panel-title">分支间重叠文件 ({{ branchOverlaps.length }})</h2>
      </template>
      <SAlert v-if="overlapWarnings.length" title="重叠扫描不完整" :description="overlapWarnings.join('；')" color="warning" />
      <SList size="sm" class="record-list">
        <SListItem v-for="ov in branchOverlaps" :key="ov.file">
          <div class="record-row">
            <div class="grow-field">
              <div class="inline-group">
                <STag color="destructive" variant="soft" size="sm">⚠ 重叠风险</STag>
                <strong class="mono">{{ ov.file }}</strong>
              </div>
              <div class="todo-rich-body">同时修改方：{{ ov.branches.join(' × ') }}</div>
            </div>
          </div>
        </SListItem>
      </SList>
    </SCard>
  </section>
</template>

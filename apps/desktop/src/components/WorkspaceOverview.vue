<script setup lang="ts">
import { computed } from 'vue';
import { SButton, SCard, SEmpty, SList, SListItem, SPopover, STag } from '@vean/ui';
import type { DaemonHealthResult, TelemetrySnapshot } from '@shadow/protocol';
import type { StartupSelfCheckResult, WorkspaceTodoItem } from '../composables/useShadowBridge';
import { formatTime, toolDisplayName } from '../modules/telemetry-display';
import AgentUsage from './AgentUsage.vue';
import DiagnosticTrend from './DiagnosticTrend.vue';

const props = defineProps<{
  project: string;
  diagnosticNotice: string;
  checkError: string;
  health: DaemonHealthResult | null;
  telemetry: TelemetrySnapshot | null;
  checks: StartupSelfCheckResult | null;
  todos: WorkspaceTodoItem[];
  connecting: boolean;
}>();
const emit = defineEmits<{
  navigate: [tab: string];
  pick: [];
  connect: [];
  recheck: [];
}>();
const pending = computed(() => props.todos.filter(todo => todo.status !== 'done'));
const checksPassed = computed(() => props.checks?.items.filter(item => item.ok).length ?? 0);
</script>

<template>
  <section class="page-content overview-page">
    <div class="overview-grid">
      <SCard class="diagnostics-summary" title="项目诊断" title-as="h2" :scrollable="false">
        <template #extra v-if="health">
          <STag variant="soft" size="md">{{ health.summary.totalFiles.toLocaleString() }} 个文件</STag>
        </template>
        <p v-if="health && diagnosticNotice" role="status">{{ diagnosticNotice }}</p>
        <div v-else-if="health" class="diagnostic-readout">
          <div>
            <strong class="diagnostic-count">{{ health.summary.errorCount.toLocaleString() }}</strong>
            <span> 个错误</span>
            <p class="supporting">{{ health.summary.warningCount.toLocaleString() }} 个警告</p>
          </div>
          <DiagnosticTrend v-if="telemetry && telemetry.convergenceHistory.length > 1" :history="telemetry.convergenceHistory" compact />
        </div>
        <div v-else class="diagnostic-placeholder">
          <strong>{{ project ? (connecting ? '正在连接项目' : '等待守护进程') : '选择你的项目' }}</strong>
          <p class="supporting">{{ project ? '连接后查看当前仓库的错误与警告。' : '打开本地项目文件夹，开始查看诊断、调用记录和待办。' }}</p>
        </div>
        <template #footer>
          <SButton v-if="health" color="primary" @click="emit('navigate', 'toolchain')">查看诊断</SButton>
          <SButton v-else-if="project" color="primary" class="sync-action" :aria-busy="connecting" :disabled="connecting" @click="emit('connect')">{{ connecting ? '连接中…' : '连接守护进程' }}</SButton>
          <SButton v-else color="primary" @click="emit('pick')">选择项目文件夹</SButton>
        </template>
      </SCard>

      <SCard title="运行环境" title-as="h2" :scrollable="false">
        <template #extra>
          <SButton variant="ghost" size="sm" @click="emit('recheck')">重新自检</SButton>
        </template>
        <p v-if="checkError" role="alert">{{ checkError }}</p>
        <SList v-else-if="checks?.items.length" size="sm" class="record-list">
          <SListItem v-for="item in checks.items" :key="item.id">
            <div class="overview-row">
              <span>{{ item.label }}</span>
              <SPopover placement="bottom-end">
                <template #trigger>
                  <SButton variant="ghost" size="sm" :color="item.ok ? 'primary' : 'warning'" :aria-label="item.label + '自检详情'">{{ item.ok ? '通过' : '需处理' }}</SButton>
                </template>
                <span>{{ item.detail }}</span>
              </SPopover>
            </div>
          </SListItem>
        </SList>
        <p v-else class="supporting">{{ checks ? '暂未取得检查结果' : '正在读取检查结果…' }}</p>
        <template #footer v-if="checks?.items.length">
          <small class="supporting">{{ checks.checkedAt }} 检查 · {{ checksPassed }}/{{ checks.items.length }} 项通过</small>
        </template>
      </SCard>
    </div>

    <AgentUsage v-if="telemetry" :telemetry="telemetry" />

    <div v-if="project" class="overview-grid">
      <SCard title="最近调用" title-as="h2" :scrollable="false">
        <template #extra><SButton variant="ghost" size="sm" @click="emit('navigate', 'cockpit')">查看轨迹</SButton></template>
        <SList v-if="telemetry?.recentEvents.length" size="sm" class="record-list">
          <SListItem v-for="event in telemetry.recentEvents.slice(0, 4)" :key="event.id">
            <div class="overview-row activity-row">
              <div><strong>{{ toolDisplayName(event.tool) }}</strong><small>{{ event.caller }} · {{ event.durationMs }} ms</small></div>
              <time :datetime="event.timestamp">{{ formatTime(event.timestamp) }}</time>
            </div>
          </SListItem>
        </SList>
        <SEmpty v-else size="sm" description="尚无 Agent 调用记录" />
      </SCard>
      <SCard title="工作区待办" title-as="h2" :scrollable="false">
        <template #extra><SButton variant="ghost" size="sm" @click="emit('navigate', 'todos')">管理待办</SButton></template>
        <SList v-if="pending.length" size="sm" class="record-list">
          <SListItem v-for="todo in pending.slice(0, 4)" :key="todo.id">
            <div class="overview-row">
              <span>{{ todo.title }}</span>
              <STag variant="soft" :color="todo.status === 'in-progress' ? 'primary' : 'accent'" size="sm">{{ todo.status === 'in-progress' ? '进行中' : '待处理' }}</STag>
            </div>
          </SListItem>
        </SList>
        <SEmpty v-else size="sm" description="当前没有待处理的事项" />
      </SCard>
    </div>
  </section>
</template>

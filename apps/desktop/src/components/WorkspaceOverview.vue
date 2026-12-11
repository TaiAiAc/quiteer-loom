<script setup lang="ts">
import { computed } from 'vue';
import { SAlert, SButton, SCard, SEmpty, SIcon, SInput, SPopover, STag } from '@vean/ui';
import type { DaemonHealthResult, GetDiagnosticsResult, TelemetrySnapshot } from '@shadow/protocol';
import type { SafetySnapshotEntry, StartupSelfCheckResult, WorkspaceTodoItem } from '../composables/useShadowBridge';
import { callerDisplayName, formatTime } from '../modules/telemetry-display';
import DesktopMetrics from './DesktopMetrics.vue';
import { pluginIcon } from './plugins/pluginIcons';

const props = defineProps<{
  project: string;
  workspace?: string;
  diagnosticNotice: string;
  frontendDiagnosticsEnabled: boolean;
  checkError: string;
  health: DaemonHealthResult | null;
  diagnostics: GetDiagnosticsResult | null;
  telemetry: TelemetrySnapshot | null;
  checks: StartupSelfCheckResult | null;
  todos: WorkspaceTodoItem[];
  snapshots: SafetySnapshotEntry[];
  plugins?: { enabled: boolean }[];
  isGit: boolean;
  snapshotReady: boolean;
  connecting: boolean;
}>();
const emit = defineEmits<{
  navigate: [tab: string];
  pick: [];
  connect: [];
  recheck: [];
  snapshot: [];
  scan: [];
  toggleTodo: [todo: WorkspaceTodoItem];
  addTodo: [];
}>();

const pending = computed(() => props.todos.filter(todo => todo.status !== 'done'));
const visibleTodos = computed(() => [...pending.value, ...props.todos.filter(todo => todo.status === 'done')].slice(0, 5));
const activity = computed(() => {
  const callers = new Set<string>();
  return props.telemetry?.recentEvents.filter(event => {
    if (callers.has(event.caller)) return false;
    callers.add(event.caller);
    return true;
  }).slice(0, 4) ?? [];
});
const metrics = computed(() => {
  const summary = props.diagnosticNotice ? undefined : props.diagnostics?.summary;
  return [
    ...(props.frontendDiagnosticsEnabled ? [
      { label: '类型检查', value: summary ? (summary.bySource.ts7 + summary.bySource['vue-tsc']) + ' 项' : '—' },
      { label: 'Oxlint', value: summary ? summary.bySource.oxlint + ' 项' : '—' },
    ] : []),
    { label: '安全快照', value: props.isGit ? props.snapshots.length : '—' },
    { label: '已启用插件', value: props.plugins ? props.plugins.filter(plugin => plugin.enabled).length + ' / ' + props.plugins.length : '—' },
  ];
});

function snapshotDate(label: string) {
  const match = /^(\d{10})-(.+)$/.exec(label);
  if (!match) return { label };
  return { label: match[2], date: new Date(Number(match[1]) * 1000).toLocaleString('zh-CN') };
}
</script>

<template>
  <section class="page-content overview-page">
    <header class="loom-page-heading">
      <div>
        <h1>{{ workspace || project || '工作台' }}</h1>
        <div class="inline-group">
          <code v-if="project">{{ project }}</code>
          <STag v-if="project && frontendDiagnosticsEnabled" :color="diagnosticNotice ? 'secondary' : 'success'" variant="soft" size="sm">
            {{ diagnosticNotice || ('诊断已就绪 · ' + diagnostics?.summary.errorCount + ' 错误') }}
          </STag>
          <p v-if="!project">选择本地工作区以连接影子工具链。</p>
        </div>
      </div>
      <div class="inline-group">
        <SButton v-if="isGit" size="sm" variant="outline" :disabled="!snapshotReady" @click="emit('snapshot')">创建快照</SButton>
        <SButton v-if="health && frontendDiagnosticsEnabled" size="sm" color="primary" @click="emit('scan')"><SIcon :icon="pluginIcon('lucide:activity')" /> 快速诊断</SButton>
        <SButton v-else-if="project && !health" size="sm" color="primary" :disabled="connecting" @click="emit('connect')">{{ connecting ? '连接中…' : '连接守护进程' }}</SButton>
        <SButton v-if="!project" size="sm" color="primary" @click="emit('pick')">选择项目文件夹</SButton>
      </div>
    </header>

    <DesktopMetrics label="工作区指标" :items="metrics" />

    <div class="overview-grid">
      <SCard :scrollable="false" class="loom-overview-card">
        <template #header>
          <div class="panel-heading">
            <h2>托管驾驶舱与 Git 安全</h2>
            <SButton size="sm" variant="ghost" @click="emit('navigate', 'cockpit')">打开驾驶舱</SButton>
          </div>
        </template>
        <section class="loom-overview-section">
          <h3>最近调用的 AI 工具</h3>
          <ul v-if="activity.length" class="loom-overview-list">
            <li v-for="event in activity" :key="event.id">
              <span><i class="loom-status-dot" :data-active="event.status === 'ok'" /> {{ callerDisplayName(event.caller) }}</span>
              <time :datetime="event.timestamp">{{ formatTime(event.timestamp) }}</time>
            </li>
          </ul>
          <SEmpty v-else size="sm" description="暂无 Agent 调用记录" />
        </section>
        <section class="loom-overview-section">
          <div class="panel-heading">
            <h3>安全快照时间线</h3>
            <SButton size="sm" variant="ghost" @click="emit('navigate', 'git-safety')">查看全部</SButton>
          </div>
          <ol v-if="snapshots.length" class="loom-overview-list loom-timeline">
            <li v-for="snap in snapshots.slice(0, 5)" :key="snap.refName">
              <span>{{ snapshotDate(snap.label).label }} <small v-if="snapshotDate(snap.label).date">{{ snapshotDate(snap.label).date }}</small></span>
              <code>{{ snap.sha }}</code>
            </li>
          </ol>
          <SEmpty v-else size="sm" :description="isGit ? '当前仓库暂无安全快照' : '选择 Git 仓库后可查看快照'" />
        </section>
      </SCard>

      <SCard :scrollable="false" class="loom-overview-card">
        <template #header>
          <div class="panel-heading">
            <h2>工作区待办 <STag v-if="project" size="sm" variant="soft">{{ pending.length }}</STag></h2>
            <SButton size="sm" variant="ghost" @click="emit('navigate', 'todos')">管理待办</SButton>
          </div>
        </template>
        <ul v-if="visibleTodos.length" class="loom-overview-list loom-todos">
          <li v-for="todo in visibleTodos" :key="todo.id">
            <label :class="{ 'loom-todo-done': todo.status === 'done' }">
              <input type="checkbox" :checked="todo.status === 'done'" @click.prevent="emit('toggleTodo', todo)" />
              <span>{{ todo.title }}</span>
            </label>
          </li>
        </ul>
        <SEmpty v-else size="sm" :description="project ? '当前工作区暂无待办' : '选择工作区后可查看待办'" />
        <SButton v-if="project" size="sm" class="loom-add-todo" variant="outline" @click="emit('addTodo')">
          <SIcon :icon="pluginIcon('lucide:plus')" /> 添加待办
        </SButton>
      </SCard>
    </div>

    <details class="loom-environment">
      <summary>运行环境 <span v-if="checks?.items.length">{{ checks.items.filter(item => item.ok).length }} / {{ checks.items.length }} 项通过</span></summary>
      <SAlert v-if="checkError" color="warning" :description="checkError" />
      <ul v-if="checks?.items.length" class="loom-overview-list">
        <li v-for="item in checks.items" :key="item.id">
          <span>{{ item.label }}</span>
          <SPopover placement="bottom-end">
            <template #trigger><SButton variant="outline" size="sm" :aria-label="item.label + '自检详情'">{{ item.ok ? '通过' : '需处理' }}</SButton></template>
            <span>{{ item.detail }}</span>
          </SPopover>
        </li>
      </ul>
      <SButton variant="outline" size="sm" @click="emit('recheck')">重新自检</SButton>
    </details>
  </section>
</template>

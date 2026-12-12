<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { SAlert, SButton, SCard, SEmpty, SIcon, SInput, SPopover, STag } from '@vean/ui';
import type { DaemonHealthResult, GetDiagnosticsResult, TelemetrySnapshot } from '@shadow/protocol';
import { pluginIssue } from '../modules/pluginMarketplace';
import { metaFor } from '../modules/pluginCatalogMeta';
import type { PluginEntry } from '../services/pluginMarketplaceApi';
import { isTauriRuntime, manageLanhuCatalog, type FeishuSessionState, type WorkspaceSourceItem } from '../composables/useShadowBridge';
import type { SafetySnapshotEntry, StartupSelfCheckResult, WorkspaceTodoItem } from '../composables/useShadowBridge';
import { callerDisplayName, formatTime } from '../modules/telemetry-display';
import DesktopMetrics from './DesktopMetrics.vue';
import { pluginIcon } from './plugins/pluginIcons';

const props = defineProps<{
  project: string;
  workspace?: string;
  diagnosticNotice: string;
  checkError: string;
  health: DaemonHealthResult | null;
  diagnostics: GetDiagnosticsResult | null;
  telemetry: TelemetrySnapshot | null;
  checks: StartupSelfCheckResult | null;
  todos: WorkspaceTodoItem[];
  snapshots: SafetySnapshotEntry[];
  plugins: PluginEntry[];
  root: string;
  sources: WorkspaceSourceItem[];
  feishuSession: FeishuSessionState;
  portCount?: number;
  aiAgents: string[];
  isGit: boolean;
  snapshotReady: boolean;
  connecting: boolean;
}>();
const emit = defineEmits<{
  navigate: [tab: string];
  preset: []; detail: [id: string];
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
const enabled = computed(() => props.plugins.filter(p => p.enabled));
const cards = computed(() => enabled.value.flatMap(plugin => {
  const meta = metaFor(plugin.id) ?? { label: plugin.name, page: undefined, primaryAction: undefined };
  const issue = pluginIssue(plugin);
  return meta.page || issue ? [{ plugin, meta, issue, id: plugin.id }] : [];
}));
const actions = computed(() => cards.value.filter(c => c.meta.primaryAction && !c.issue).slice(0,2));
const feishuCount = computed(() => props.sources.filter(s => s.kind === 'feishu-table').length);
const lanhuSources = computed(() => props.sources.filter(s => s.kind === 'lanhu'));
const lanhu = ref<{ pages: number; failed: number }>();
watch([() => props.root, lanhuSources, () => cards.value.some(c => c.id === 'lanhu-design' && !c.issue)], async ([root, sources, on], _, cleanup) => {
  let current = true;
  cleanup(() => { current = false; });
  lanhu.value = undefined;
  if (!on || !root || !isTauriRuntime()) return;
  try {
    const catalogs = await Promise.all(sources.map(s => manageLanhuCatalog(root, s.alias, 'get')));
    if (current) lanhu.value = {
      pages: catalogs.reduce((n, c) => n + (c.catalog?.pages.filter(p => p.syncedAt).length ?? 0), 0),
      failed: catalogs.reduce((n, c) => n + (c.queue?.failedPages ?? c.catalog?.failedPages ?? []).length, 0),
    };
  } catch { /* The source workspace exposes the read error and retry controls. */ }
}, { immediate: true });
const pluginMetrics = computed<Record<string,{ label: string; value: string | number }>>(() => ({
  'quiteer-plugin-feishu-tables': { label: '飞书资料源', value: feishuCount.value },
  'lanhu-design': { label: '蓝湖已同步页', value: lanhu.value?.pages ?? '—' },
  'frontend-diagnostics': { label: '诊断错误', value: props.diagnostics?.summary.errorCount ?? '—' },
  'git-safety': { label: '安全快照', value: props.isGit ? props.snapshots.length : '—' },
  'port-radar': { label: '监听端口', value: props.portCount ?? '—' },
  'ai-harness': { label: '已同步 AI 工具', value: props.aiAgents.length },
}));
interface Widget {
  summary: string;
  timeline?: { key: string; label: string; detail?: string }[];
  createSnapshot?: boolean;
}
const widgets = computed<Record<string, Widget>>(() => ({
  'quiteer-plugin-feishu-tables': {
    summary: [props.feishuSession.error ? '绑定状态读取失败' : props.feishuSession.loggedIn
      ? (props.feishuSession.userName || '已绑定') : '未绑定账号', feishuCount.value + ' 个资料源'].join(' · '),
  },
  'lanhu-design': {
    summary: lanhuSources.value.length + ' 个资料源 · 已同步 ' + (lanhu.value?.pages ?? '—') + ' 页 · 待重试 ' + (lanhu.value?.failed ?? '—') + ' 页',
  },
  'git-safety': {
    summary: props.snapshots.length ? props.snapshots.length + ' 个安全快照' : '暂无安全快照',
    createSnapshot: true,
    timeline: props.snapshots.slice(0,5).map(snap => {
      const {label, date} = snapshotDate(snap.label);
      return { key:snap.refName, label, detail:[date, snap.sha].filter(Boolean).join(' · ') };
    }),
  },
  'ai-harness': {
    summary: props.aiAgents.join(' · ') || '暂无已同步工具',
    timeline: activity.value.map(event => ({ key:event.id, label:callerDisplayName(event.caller), detail:formatTime(event.timestamp) })),
  },
}));
const metrics = computed(() => {
  const pluginItems = cards.value.filter(c => !c.issue && pluginMetrics.value[c.id])
    .slice(0, 3).map(c => pluginMetrics.value[c.id]);
  return [
    { label: '已启用插件', value: enabled.value.length + ' / ' + props.plugins.length },
    ...(pluginItems.length ? pluginItems : [{ label: '待办事项', value: props.project ? pending.value.length : '—' }]),
  ];
});
const environment = computed(() => [
  ...(props.checks?.items ?? []).filter(item => item.id !== 'runners' || enabled.value.some(p => p.mode === 'external-cli' || p.mode === 'mcp-bridge')),
  ...enabled.value.flatMap(p => p.doctor.map(check => ({ id: p.id + '/' + check.id, label: p.name + ' · ' + check.label,
    ok: check.status === 'pass', detail: check.message ?? check.version ?? check.label }))),
]);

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
          <STag v-if="project && cards.some(c => c.id === 'frontend-diagnostics')" :color="diagnosticNotice ? 'secondary' : 'success'" variant="soft" size="sm">
            {{ diagnosticNotice || ('诊断已就绪 · ' + diagnostics?.summary.errorCount + ' 错误') }}
          </STag>
          <p v-if="!project">选择本地工作区以连接影子工具链。</p>
        </div>
      </div>
      <div class="inline-group">
        <SButton v-for="card in actions" :key="card.id" size="sm" variant="outline" @click="emit('navigate', card.meta.page!)">{{ card.meta.primaryAction }}</SButton>
        <template v-if="!actions.length">
          <SButton size="sm" @click="emit('navigate', 'plugins-hub')">管理插件</SButton>
          <SButton size="sm" variant="outline" @click="emit('addTodo')">+ 新建待办</SButton>
        </template>
      </div>
    </header>

    <DesktopMetrics label="工作区指标" :items="metrics" />

    <div class="overview-grid">
      <div class="section-stack">
        <SCard v-if="!enabled.length" :scrollable="false" title="选择岗位预设">
          <SButton size="sm" variant="outline" @click="emit('preset')">选择岗位预设</SButton>
        </SCard>
        <template v-for="card in cards" :key="card.id">
          <div v-if="card.issue" class="panel-heading">
            <span>{{ card.meta.label }} · {{ card.issue.label }} {{ card.plugin.conflictNotice }}</span><SButton size="sm" variant="ghost" @click="emit('detail', card.plugin.id)">{{ card.issue.kind === 'conflict' ? '查看详情' : '前往体检' }}</SButton>
          </div>
          <SCard v-else :scrollable="false" class="loom-overview-card">
            <div class="panel-heading"><h2>{{ card.meta.label }}</h2><SButton size="sm" variant="ghost" @click="emit('navigate', card.meta.page!)">打开工作区</SButton></div>
            <template v-if="widgets[card.id]">
              <p>{{ widgets[card.id].summary }}</p>
              <SButton v-if="widgets[card.id].createSnapshot" size="sm" :disabled="!isGit || !snapshotReady" @click="emit('snapshot')">创建快照</SButton>
              <ol v-if="widgets[card.id].timeline?.length" class="loom-overview-list">
                <li v-for="item in widgets[card.id].timeline" :key="item.key"><span>{{ item.label }}</span><small>{{ item.detail }}</small></li>
              </ol>
            </template>
            <p v-else-if="pluginMetrics[card.id]">{{ pluginMetrics[card.id].label }} · {{ pluginMetrics[card.id].value }}</p>
          </SCard>
        </template>
      </div>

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
      <summary>运行环境 <span v-if="environment.length">{{ environment.filter(item => item.ok).length }} / {{ environment.length }} 项通过</span></summary>
      <SAlert v-if="checkError" color="warning" :description="checkError" />
      <ul v-if="environment.length" class="loom-overview-list">
        <li v-for="item in environment" :key="item.id">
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

<style scoped>
@media (min-width: 900px) { .overview-grid { grid-template-columns:minmax(0,7fr) minmax(0,5fr); align-items:start; } }
:deep(.loom-metrics) { grid-template-columns:repeat(auto-fit,minmax(min(9rem,100%),1fr)); }
</style>

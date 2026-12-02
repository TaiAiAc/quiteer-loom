<script setup lang="ts">
import type { AgentTaskPacket, DaemonHealthResult, GetDiagnosticsResult, QuiteerPluginManifest, TaskPacketListItem, TelemetrySnapshot } from '@shadow/protocol';
import DocumentSourceDialog from './components/DocumentSourceDialog.vue';
import { SAlert, SAppShell, SIcon, SButton, SButtonIcon, SCard, SCheckbox, SClipboard, SConfigProvider, SDialog, SEmpty, SInput, SLabel, SLayoutTrigger, SList, SListItem, SScrollArea, SSegment, SSelect, SSeparator, SSwitch, STable, STabs, STag, toast, type TableColumn } from '@vean/ui';
import { computed, onMounted, onUnmounted, ref, watch, type Ref } from 'vue';
import {
  createSafetySnapshot,
  detectInstalledAgents,
  configureDeepSeek,
  discoverExternalPlugins,
  manageTaskVersion,
  queryTaskPacketVersion,
  type VersionedTaskDetail,
  queryTasks,
  installCuratedSkill,
  uninstallSkill,
  isTauriRuntime,
  listInstalledSkills,
  killProcessByPid,
  listGitWorktrees,
  listSafetySnapshots,
  hideMainToTray,
  listenTrayEvents,
  notifyDesktop,
  queryDaemonHealth,
  queryTelemetry,
  queryDiagnostics,
  readProjectRules,
  runProjectPreflight,
  scanListeningPorts,
  startManagedDaemon,
  stopManagedDaemon,
  syncProjectRules,
  triggerIncrementalLint,
  updateTrayStatus,
  writeAgentConfig,
  type GitWorktreeEntry,
  type ListeningPortEntry,
  type PreflightReport,
  type ProjectRulesState,
  type InstalledSkillInfo,
  type SafetySnapshotEntry,
  queryWorkspaceTodos,
  createWorkspaceTodo,
  editWorkspaceTodoItem,
  removeWorkspaceTodoItem,
  detectRuntimePrereqs,
  runStartupSelfCheck,
  queryWorkspaceSources,
  openWorkspaceSourceLink,
  saveWorkspaceSource,
  removeWorkspaceSource,
  type WorkspaceSourceItem,
  type WorkspaceSourceKind,
  pickWorkspaceDirectory,
  loadWorkspacesRegistry,
  saveWorkspacesRegistry,
  type RegisteredWorkspace,
  getFeishuSessionStatus,
  manageFeishuCli,
  pullWorkspaceSource,
  startRealFeishuQrLogin,
  logoutFeishu,
  type FeishuSessionState,
  type FeishuProgress,
  queryFileLocks,
  unlockFileLock,
  queryBranchOverlaps,
  type FileLockEntry,
  type BranchOverlapEntry,
  dbGetAllSettings,
  dbSetSetting,
  dbSyncTelemetry,
  dbQueryTelemetryHistory,
  dbAppendRuntimeLog,
  dbSyncTodos,
  type RuntimePrereqs,
  type StartupSelfCheckResult,
  type WorkspaceTodoItem,
  type TodoAttachmentItem,
} from './composables/useShadowBridge';
import { buildAgentAdapterGuides, computeDisabledCapabilities, DEFAULT_AGENT_BUNDLE_OPTIONS, type AgentAdapterId } from './modules/agent-adapters';
import { runShadowEngine, type ShadowEngineAction } from './composables/useShadowBridge';
import { DESKTOP_MODULES } from './modules/registry';
import { CURATED_SKILLS, type CuratedSkillEntry } from './modules/skills-catalog';
import FeishuConnection, { type FeishuAction } from './components/FeishuConnection.vue';
import OperationHistory from './components/OperationHistory.vue';
import FeishuRecordsDialog from './components/FeishuRecordsDialog.vue';
import ConfirmActionDialog, { type ConfirmationRequest } from './components/ConfirmActionDialog.vue';
import { defaultDesktopTheme, storedDesktopTheme, themeKey } from './desktop-theme';
import { useAutoHarness } from './composables/useAutoHarness';
import DesktopThemeControls from './components/DesktopThemeControls.vue';
import DesktopUpdater from './components/DesktopUpdater.vue';
import DesktopPageHeader from './components/DesktopPageHeader.vue';
import CockpitPanel from './components/CockpitPanel.vue';
import WorkspaceOverview from './components/WorkspaceOverview.vue';
import { formatTokens } from './modules/telemetry-display';
import TodoComposerModal, { type TodoSubmission } from './components/TodoComposerModal.vue';
import WorkspaceTodoList, { type TodoViewMode } from './components/WorkspaceTodoList.vue';

const urlParams = new URLSearchParams(window.location.search);
const activeTab = ref('overview');
const sidebarOpen = ref(true);
const activeAgent = ref<AgentAdapterId>('claude-code');
const rawSavedProject = localStorage.getItem('quiteer_last_project') || '';
const sanitizedSavedProject = rawSavedProject === '/path/to/your-vue-desktop-app' ? '' : rawSavedProject;
if (rawSavedProject === '/path/to/your-vue-desktop-app') {
  localStorage.removeItem('quiteer_last_project');
}
const projectRoot = ref(urlParams.get('project') || sanitizedSavedProject);
const notificationsEnabled = ref(localStorage.getItem('quiteer_notify') !== '0');

const health = ref<DaemonHealthResult | null>(null);
const folderHealthMap = ref<Record<string, DaemonHealthResult | null>>({});
const diagResult = ref<GetDiagnosticsResult | null>(null);
const preflight = ref<PreflightReport | null>(null);
const telemetry = ref<TelemetrySnapshot | null>(null);
let pollTimer: number | null = null;
let pollInFlight = false;
const scanning = ref(false);
const lintError = ref('');
let observingDaemon = false;

const diagnosticNotice = computed(() => {
  if (!health.value) return loading.value ? '正在连接守护进程' : '未连接守护进程';
  if (scanning.value) return '正在执行 Lint';
  if (lintError.value) return `Lint 未完成：${lintError.value}`;
  const result = diagResult.value;
  if (!result) return '尚未取得诊断结果';
  for (const engine of [result.engineStatus.lint, result.engineStatus.typecheck]) {
    if (!engine.active || engine.status === 'error' || engine.status === 'disabled') {
      return `诊断未完成：${engine.name} · ${engine.detail || engine.status}`;
    }
    if (engine.status === 'running' || engine.status === 'idle') return `等待 ${engine.name} 完成检查`;
  }
  if (!result.engineStatus.typecheck.hasVerifiedResult) return '尚无已确认的类型检查结果';
  return '';
});
let lastErrorCount: number | null = null;
let lastLoopSignature = '';
const installedAgents = ref<Record<AgentAdapterId, boolean>>({
  deepseek: false,
  'claude-code': false,
  antigravity: false,
  codex: false,
  cursor: false,
});

const ports = ref<ListeningPortEntry[]>([]);
const rulesState = ref<ProjectRulesState>({ content: '', files: [] });
const selectedRuleTargets = ref<string[]>(['~/.codex/AGENTS.md', '~/.gemini/config/rules/quiteer-loom.md', '~/.claude/CLAUDE.md']);
const worktrees = ref<GitWorktreeEntry[]>([]);
const snapshots = ref<SafetySnapshotEntry[]>([]);
const snapshotLabel = ref('before-ai-edit');
const installedSkills = ref<InstalledSkillInfo[]>([]);
const skillGlobalScope = ref(true);
const installingSkillIds = ref<string[]>([]);
function isInstallingSkill(id: string): boolean {
  return installingSkillIds.value.includes(id);
}
const externalPlugins = ref<QuiteerPluginManifest[]>([]);
const taskList = ref<TaskPacketListItem[]>([]);
const selectedTask = ref<VersionedTaskDetail | null>(null);
const retentionCap = ref<number>(5);
const taskViewMode = ref<'grid' | 'list' | 'raw'>('grid');
const taskSearch = ref('');
const selectedChunkIds = ref<string[]>([]);

interface ParsedTaskRow {
  id: string;
  title: string;
  raw: string;
}

const parsedTaskRows = computed<ParsedTaskRow[]>(() => {
  const txt = selectedTask.value?.compactText ?? '';
  const rows: ParsedTaskRow[] = [];
  for (const line of txt.split('\n')) {
    const m = line.match(/^\d+\.\s+(.*)$/);
    if (!m) continue;
    const raw = m[1].trim();
    const recMatch = raw.match(/record_id:\s*([A-Za-z0-9_-]+)/);
    const id = recMatch ? recMatch[1] : `row-${rows.length + 1}`;
    rows.push({ id, title: raw.slice(0, 96), raw });
  }
  const q = taskSearch.value.trim().toLowerCase();
  return q ? rows.filter((r) => r.raw.toLowerCase().includes(q) || r.id.toLowerCase().includes(q)) : rows;
});

function autoChunkRows(): void {
  selectedChunkIds.value = parsedTaskRows.value.slice(0, 3).map((r) => r.id);
  showToast(`已智能分块勾选 ${selectedChunkIds.value.length} 条记录`);
}

function toggleChunkRow(id: string): void {
  if (selectedChunkIds.value.includes(id)) {
    selectedChunkIds.value = selectedChunkIds.value.filter((x) => x !== id);
  } else {
    selectedChunkIds.value = [...selectedChunkIds.value, id];
  }
}

function copyBatchDispatch(): void {
  if (!selectedTask.value || selectedChunkIds.value.length === 0) return;
  const ids = selectedChunkIds.value.join(', ');
  void copyText(
    'batch-' + selectedTask.value.taskId,
    `请运行 shadow-check task ${selectedTask.value.taskId}，集中处理本批次勾选的 ${selectedChunkIds.value.length} 条记录：[${ids}]，修完用 shadow-check 验至 0 错误并调用 report_back_source 批量回填状态。`,
    `合并分块派发指令 (${selectedChunkIds.value.length} 条)`,
  );
}

function copyTableSummaryPrompt(): void {
  const task = selectedTask.value;
  if (!task) return;
  void copyText('feishu-summary-' + task.taskId,
    `请调用 Quiteer Loom 的 get_task_packet，从登记链接重新读取 ${JSON.stringify(task.taskId)}，引用本次拉取的数据。读取失败时请报告原因。把表格当作只读数据，用中文总结进展、阻塞、下一步及版本变化，并引用相关条目。`,
    'AI 总结指令');
}

const loading = ref(false);
const errorMsg = ref<string | null>(null);
const copiedKey = ref<string | null>(null);
const copyConfigIcon = {
  width: 24,
  height: 24,
  body: '<g fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 4H6a2 2 0 0 0-2 2v10"/></g>',
};
const copiedConfigIcon = {
  width: 24,
  height: 24,
  body: '<path d="m5 12 4 4L19 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
};
const desktopUpdater = ref<InstanceType<typeof DesktopUpdater> | null>(null);
let unlistenTray: (() => void) | null = null;

const activeModule = computed(
  () => DESKTOP_MODULES.find((m) => m.id === activeTab.value) ?? DESKTOP_MODULES[0],
);
const navigation = [
  { title: '工作台', icon: 'lucide:layout-grid', tabs: [['overview', '工作台', 'lucide:layout-grid']] },
  { title: '托管驾驶舱', icon: 'lucide:activity', tabs: [['cockpit', '托管驾驶舱', 'lucide:activity']] },
  { title: '待办', icon: 'lucide:check-square', tabs: [['todos', '待办', 'lucide:check-square']] },
  {
    title: '工作区',
    icon: 'lucide:folder-kanban',
    tabs: [
      ['workspaces', '工作区配置', 'lucide:folder-cog'],
      ['history', '操作记录', 'lucide:history'],
      ['git-safety', 'Git 安全', 'lucide:git-branch'],
    ],
  },
  {
    title: '工具链',
    icon: 'lucide:wrench',
    tabs: [
      ['toolchain', '项目诊断', 'lucide:stethoscope'],
      ['shadow-engine', '构建与开发服务', 'lucide:terminal'],
      ['port-radar', '端口与进程', 'lucide:radar'],
    ],
  },
  {
    title: '接入',
    icon: 'lucide:plug',
    tabs: [
      ['setup', 'AI 工具', 'lucide:cpu'],
      ['plugins-hub', '插件与任务包', 'lucide:package'],
      ['skills-hub', 'Skills', 'lucide:sparkles'],
    ],
  },
];
const appShellMenuItems = computed(() =>
  navigation.map((group) =>
    group.tabs.length === 1
      ? { value: group.tabs[0][0], label: group.title, icon: group.icon }
      : {
          value: `group:${group.title}`,
          label: group.title,
          icon: group.icon,
          children: group.tabs.map(([value, label, icon]) => ({ value, label, icon })),
        },
  ),
);
const expandedNavGroups = ref<string[]>([]);
const appShellMenuProps = computed(() => ({
  tree: {
    expanded: expandedNavGroups.value,
    'onUpdate:expanded': (groups: string[]) => { expandedNavGroups.value = groups.slice(-1); },
  },
}));
const devStatus = ref('');
let engineVersion = 0;
function updateDevStatus(result: Awaited<ReturnType<typeof runShadowEngine>>) {
  if (!result.state) return;
  const labels = { starting: '正在启动', ready: '正在运行', stopped: '已停止' };
  devStatus.value = labels[result.state] + (result.state === 'ready' && result.url ? ' · ' + result.url : '');
}
async function refreshDevState() {
  if (activeTab.value !== 'shadow-engine' || !health.value || engineBusy.value || !isTauriRuntime()) return;
  const version = ++engineVersion;
  try {
    const result = await runShadowEngine(projectRoot.value, 'get_runtime_logs');
    if (version === engineVersion) updateDevStatus(result);
  } catch { if (version === engineVersion) devStatus.value = '无法读取开发服务状态'; }
}
const engineOutput = ref('');
const engineBusy = ref(false);
watch(projectRoot, () => {
  ++engineVersion;
  devStatus.value = '';
  observingDaemon = false;
  lintError.value = '';
  scanning.value = false;
  engineOutput.value = '';
  engineBusy.value = false;
  worktrees.value = [];
  snapshots.value = [];
  if (activeTab.value === 'git-safety') void refreshGitSafety();
  loading.value = false;
  health.value = null;
  telemetry.value = null;
  diagResult.value = null;
  preflight.value = null;
  todos.value = [];
  todoModalOpen.value = false;
  editingTodo.value = null;
  todoError.value = '';
  todoReadError.value = '';
  lightboxSrc.value = null;
  pendingConfirmation.value = null;
  lastErrorCount = null;
  lastLoopSignature = '';
}, { flush: 'sync' });
async function runEngine(action: ShadowEngineAction) {
  const project = projectRoot.value;
  const version = ++engineVersion;
  engineBusy.value = true;
  try {
    const result = await runShadowEngine(project, action);
    if (version !== engineVersion) return;
    updateDevStatus(result);
    const output = action === 'get_runtime_logs' ? result.logs ?? result.compactText : result.compactText;
    engineOutput.value = output ?? '';
    void dbAppendRuntimeLog(project, 'info', action, engineOutput.value.slice(0, 4000));
  } catch (err) {
    const msg = String(err);
    if (project === projectRoot.value) engineOutput.value = msg;
    void dbAppendRuntimeLog(project, 'error', action, msg);
  } finally { if (project === projectRoot.value) engineBusy.value = false; }
}

const INTEGRATION_SWITCHES: Array<{ key: keyof typeof DEFAULT_AGENT_BUNDLE_OPTIONS; label: string; desc: string; tag: string }> = [
  { key: 'enableDiagnostics', label: '影子实时诊断', desc: 'oxlint 快通道 + TS 7.1 / vue-tsc 热通道', tag: '核心' },
  { key: 'enableRepoMap', label: 'Rust 读目录与骨架', desc: 'shadow-check map / skim 低 Token 读代码', tag: 'Rust' },
  { key: 'enableIpcAndImpact', label: 'IPC 桥与影响面分析', desc: '静态校验 Electron / Tauri 调用与反向引用', tag: '静态' },
  { key: 'enableWorkspaceTodos', label: '工作区待办队列', desc: '人类待办富文本/贴图 + 0 报错被动提醒', tag: '协作' },
  { key: 'enableGitSnapshots', label: '零侵入 Git 快照', desc: 'refs/quiteer-snapshots/* 无污染安全回滚点', tag: '安全' },
  { key: 'enablePluginsHub', label: '外部插件与任务包', desc: '飞书表格 / MasterGo 等外部插件与任务包归档', tag: '扩展' },
  { key: 'includeChromeDevTools', label: 'Chrome DevTools MCP', desc: '让 Agent 直接读取控制台、DOM 与网络请求', tag: '推荐' },
  { key: 'includeModernWebGuidance', label: 'Modern Web Guidance', desc: 'Chrome 官方现代 Web 平台最佳实践 Skill', tag: 'Skill' },
  { key: 'includeWindowsMcp', label: 'Windows 桌面操控 (Windows-MCP)', desc: 'CursorTouch/Windows-MCP · 基于 UIA 无障碍树精准操作 Win 窗口', tag: 'Win' },
  { key: 'includeMacPeekaboo', label: 'macOS 桌面操控 (Peekaboo)', desc: 'openclaw/Peekaboo · 24 个原生 macOS 无障碍与截图操控工具', tag: 'macOS' },
];
const runtimePrereqs = ref<RuntimePrereqs>({ node: true, npx: true, uvx: false, bundledSidecar: true });
const selfCheckError = ref('');
const selfCheck = ref<StartupSelfCheckResult | null>(null);
const pendingConfirmation = ref<ConfirmationRequest | null>(null);

function requestConfirm(request: ConfirmationRequest): void {
  pendingConfirmation.value = request;
}

function dismissConfirmDialog(): void {
  pendingConfirmation.value = null;
}

async function acceptConfirmDialog(): Promise<void> {
  const request = pendingConfirmation.value;
  dismissConfirmDialog();
  try { await request?.onConfirm(); }
  catch (err) { showToast(String(err)); }
}
async function triggerSelfCheck(manual = false): Promise<void> {
  if (!isTauriRuntime()) return;
  selfCheckError.value = '';
  try { selfCheck.value = await runStartupSelfCheck(); }
  catch (err) { selfCheck.value = null; selfCheckError.value = String(err); return; }
  if (manual) showToast(selfCheck.value.items.length
    ? `启动自检完成：${selfCheck.value.items.filter((i) => i.ok).length}/${selfCheck.value.items.length} 项通过`
    : '请在桌面端运行环境自检');
}
const integrationToggles = ref<typeof DEFAULT_AGENT_BUNDLE_OPTIONS>({ ...DEFAULT_AGENT_BUNDLE_OPTIONS });
const visibleIntegrationSwitches = computed(() => activeAgent.value === 'deepseek'
  ? INTEGRATION_SWITCHES.filter(item => item.key === 'enableRepoMap' || item.key === 'enableWorkspaceTodos') : INTEGRATION_SWITCHES);
const dshDisabled = computed(() => computeDisabledCapabilities({
  enableRepoMap: integrationToggles.value.enableRepoMap,
  enableWorkspaceTodos: integrationToggles.value.enableWorkspaceTodos,
}).join(','));
const dshCommand = ref('');
const dshError = ref('');
const dshBusy = ref(false);
watch([projectRoot, dshDisabled], () => { dshCommand.value = ''; dshError.value = ''; });
async function generateDshSetup() {
  const project = projectRoot.value.trim();
  const disabled = dshDisabled.value;
  if (!project || dshBusy.value) return;
  dshBusy.value = true;
  dshCommand.value = '';
  dshError.value = '';
  try {
    const command = await configureDeepSeek(project, disabled);
    if (project === projectRoot.value.trim() && disabled === dshDisabled.value) dshCommand.value = command;
  } catch (error) {
    if (project === projectRoot.value.trim() && disabled === dshDisabled.value) dshError.value = String(error);
  } finally { dshBusy.value = false; }
}
const enabledIntegrationCount = computed(
  () => visibleIntegrationSwitches.value.filter((s) => integrationToggles.value[s.key]).length,
);
function toggleIntegration(key: keyof typeof DEFAULT_AGENT_BUNDLE_OPTIONS): void {
  integrationToggles.value[key] = !integrationToggles.value[key];
}
function enableAllIntegrations(): void {
  for (const item of visibleIntegrationSwitches.value) integrationToggles.value[item.key] = true;
  showToast('已开启当前工具的全部集成能力');
}
const autoHarness = useAutoHarness(projectRoot, computed(() => computeDisabledCapabilities(integrationToggles.value).join(',')));
const agentGuides = computed(() =>
  buildAgentAdapterGuides(projectRoot.value, {
    ...integrationToggles.value,
    mcpCommand: runtimePrereqs.value.mcpCommand || undefined,
    mcpPrefixArgs: runtimePrereqs.value.mcpServerPath ? [runtimePrereqs.value.mcpServerPath] : undefined,
  }),
);
const skillBudget = computed(() => {
  const alwaysOn = installedSkills.value.reduce((sum, s) => sum + s.alwaysOnTokens, 0);
  const peakTrigger = installedSkills.value.reduce((max, s) => Math.max(max, s.triggerTokens), 0);
  const totalTrigger = installedSkills.value.reduce((sum, s) => sum + s.triggerTokens, 0);
  const pct = Math.min(100, Math.round((alwaysOn / 1200) * 100));
  const heavy = alwaysOn > 900 || totalTrigger > 10000;
  return { alwaysOn, peakTrigger, totalTrigger, pct, heavy };
});

function findInstalledSkill(id: string, flag?: string): InstalledSkillInfo | undefined {
  return installedSkills.value.find((s) => s.name === id || (flag && s.name === flag));
}

const currentAgentGuide = computed(
  () => agentGuides.value.find((g) => g.id === activeAgent.value) ?? agentGuides.value[0],
);

function toggleNotifications(): void {
  notificationsEnabled.value = !notificationsEnabled.value;
  localStorage.setItem('quiteer_notify', notificationsEnabled.value ? '1' : '0');
  void dbSetSetting('notify', notificationsEnabled.value ? '1' : '0').catch(err => showToast(String(err)));
  showToast(notificationsEnabled.value ? '已开启桌面系统通知' : '已静音桌面系统通知');
}

function pushNotify(title: string, body: string): void {
  if (notificationsEnabled.value) {
    void notifyDesktop(title, body);
  }
}

function showToast(msg: string): void {
  toast(msg, { id: 'desktop-feedback', duration: 2600 });
}

async function handlePickTopbarDir(): Promise<void> {
  if (!registryReady.value) { await initWorkspaces(); if (!registryReady.value) return; }
  const picked = await pickWorkspaceDirectory(projectRoot.value).catch(error => { showToast(String(error)); return null; });
  if (!picked || picked.cancelled || !picked.path) return;
  projectRoot.value = picked.path;
  localStorage.setItem('quiteer_last_project', picked.path);
  const existing = workspaces.value.find((w) => workspaceFolders(w).includes(picked.path!));
  if (existing) {
    selectedWorkspacePath.value = existing.path;
  } else {
    const ws: RegisteredWorkspace = {
      id: `ws-${Date.now().toString(36)}`,
      name: picked.name || folderBasename(picked.path),
      path: picked.path,
      folders: [picked.path],
      sources: [],
    };
    workspaces.value.unshift(ws);
    selectedWorkspacePath.value = ws.path;
    await persistWorkspaces();
  }
  await connectAndStart();
  void refreshTodos();
  void refreshShieldState();
}

async function refreshWorkspaceFoldersHealth(ws?: RegisteredWorkspace): Promise<void> {
  if (!ws) return;
  const folders = workspaceFolders(ws);
  const next: Record<string, DaemonHealthResult | null> = { ...folderHealthMap.value };
  await Promise.all(
    folders.map(async (folder) => {
      try {
        next[folder] = await queryDaemonHealth(folder);
      } catch {
        next[folder] = null;
      }
    }),
  );
  folderHealthMap.value = next;
}

async function connectAndStart(): Promise<void> {
  const targetRoot = projectRoot.value.trim();
  if (!targetRoot) {
    showToast('请先点击顶部「选择目录」或粘贴真实的本地项目路径');
    return;
  }
  localStorage.setItem('quiteer_last_project', targetRoot);
  observingDaemon = true;
  lintError.value = '';
  loading.value = true;
  errorMsg.value = null;
  try {
    await startManagedDaemon(targetRoot);
    const [h, d, pf, tel] = await Promise.all([
      queryDaemonHealth(targetRoot),
      queryDiagnostics(targetRoot),
      runProjectPreflight(targetRoot),
      queryTelemetry(targetRoot),
    ]);
    if (targetRoot !== projectRoot.value) return;
    health.value = h;
    folderHealthMap.value = { ...folderHealthMap.value, [targetRoot]: h };
    diagResult.value = d;
    preflight.value = pf;
    telemetry.value = tel;
    if (tel?.recentEvents?.length) {
      void dbSyncTelemetry(targetRoot, tel.recentEvents);
    }
    lastErrorCount = diagnosticNotice.value ? null : h.summary.errorCount;
    await updateTrayStatus(
      diagnosticNotice.value || `${h.summary.errorCount} 错误 · ${h.summary.warningCount} 警告 (${h.projectHash})`,
    );

    const ws = activeWorkspace.value;
    const siblingFolders = ws ? workspaceFolders(ws).filter((f) => f !== targetRoot) : [];
    if (siblingFolders.length > 0) {
      void Promise.allSettled(siblingFolders.map((f) => startManagedDaemon(f))).then(() =>
        refreshWorkspaceFoldersHealth(ws),
      );
      showToast(`守护进程已就绪，并同步拉起工作区其余 ${siblingFolders.length} 个子仓`);
    } else {
      showToast('守护进程已就绪并同步诊断');
    }
  } catch (err) {
    if (targetRoot !== projectRoot.value) return;
    health.value = null;
    diagResult.value = null;
    errorMsg.value = err instanceof Error ? err.message : String(err);
    await updateTrayStatus('未连接守护进程');
  } finally {
    if (targetRoot === projectRoot.value) loading.value = false;
  }
}

async function stopCurrentDaemon(): Promise<void> {
  observingDaemon = false;
  try {
    const ws = activeWorkspace.value;
    const targets = ws ? workspaceFolders(ws) : [projectRoot.value];
    await Promise.allSettled(targets.map((f) => stopManagedDaemon(f)));
    health.value = null;
    diagResult.value = null;
    const cleared: Record<string, DaemonHealthResult | null> = { ...folderHealthMap.value };
    for (const f of targets) cleared[f] = null;
    folderHealthMap.value = cleared;
    await updateTrayStatus('已停止');
    showToast(targets.length > 1 ? `已停止工作区全部 ${targets.length} 个后台守护进程` : '已停止当前项目的后台守护进程');
  } catch (err) {
    showToast(err instanceof Error ? err.message : String(err));
  }
}

async function runLintNow(): Promise<void> {
  if (!health.value || scanning.value || loading.value) return;
  const project = projectRoot.value;
  scanning.value = true;
  lintError.value = '';
  try {
    await triggerIncrementalLint(project);
    const result = await queryDiagnostics(project);
    if (project !== projectRoot.value) return;
    diagResult.value = result;
  } catch (err) {
    if (project === projectRoot.value) lintError.value = String(err);
  } finally {
    if (project === projectRoot.value) scanning.value = false;
  }
  if (project !== projectRoot.value) return;
  const message = diagnosticNotice.value || `增量 Lint 扫描完成，${diagResult.value?.summary.errorCount} 个错误`;
  showToast(message);
  await updateTrayStatus(message);
}

const activePluginWorkspacePath = computed(() => selectedWorkspace.value?.path || projectRoot.value);
let packetRequest = 0;

async function refreshPluginsAndTasks(): Promise<void> {
  const targetRoot = activePluginWorkspacePath.value;
  const [plugins, tasks] = await Promise.allSettled([
    discoverExternalPlugins(),
    targetRoot ? queryTasks(targetRoot) : Promise.resolve([]),
  ]);
  if (targetRoot !== activePluginWorkspacePath.value) return;
  if (plugins.status === 'fulfilled') externalPlugins.value = plugins.value;
  else showToast(String(plugins.reason));
  taskList.value = tasks.status === 'fulfilled' ? tasks.value : [];
  if (tasks.status === 'rejected') showToast('无法读取工作区任务包：' + String(tasks.reason));
  if (taskList.value.length > 0) {
    const selected = taskList.value.find(item => item.taskId === selectedTask.value?.taskId) ?? taskList.value[0];
    try { await selectTaskItem(selected.taskId); }
    catch (err) { if (targetRoot === activePluginWorkspacePath.value) showToast(String(err)); }
  } else {
    packetRequest++;
    selectedTask.value = null;
  }
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

async function selectTaskItem(taskId: string, version?: number): Promise<void> {
  const root = activePluginWorkspacePath.value;
  const request = ++packetRequest;
  const detail = await queryTaskPacketVersion(root, taskId, version);
  if (request !== packetRequest || root !== activePluginWorkspacePath.value) return;
  selectedTask.value = detail;
  selectedChunkIds.value = [];
  if (detail) retentionCap.value = detail.maxVersions;
}

function requestPruneTaskVersions(): void {
  if (!selectedTask.value) return;
  requestConfirm({
    title: '清理任务包旧版本？',
    message: '将删除超出保留数量且未固定的旧版本。',
    confirmLabel: '清理旧版',
    danger: true,
    onConfirm: () => handleVersionAction('prune'),
  });
}

async function handleVersionAction(action: 'pin' | 'unpin' | 'delete' | 'prune'): Promise<void> {
  if (!selectedTask.value) return;
  const taskId = selectedTask.value.taskId;
  const ver = selectedTask.value.version;
  try {
    const res = await manageTaskVersion(activePluginWorkspacePath.value, taskId, action, ver, retentionCap.value);
    if (action === 'prune') {
      showToast(`已清理 ${res.removedVersions.length} 个超限旧版，释放 ${formatBytes(res.freedBytes)}`);
    } else if (action === 'pin') {
      showToast(`已固定 v${ver}（自动清理时跳过）`);
    } else if (action === 'unpin') {
      showToast(`已取消固定 v${ver}`);
    } else if (action === 'delete') {
      showToast(`已删除 v${ver}`);
    }
    await selectTaskItem(taskId, action === 'pin' || action === 'unpin' ? ver : undefined);
  } catch (err) {
    showToast(err instanceof Error ? err.message : String(err));
  }
}

const portFilterMode = ref<'dev' | 'all'>('dev');
const portSearch = ref('');

type PortKind = 'dev' | 'app' | 'system';

const KNOWN_PORT_HINTS: Record<number, string> = {
  135: 'Windows RPC 终结点映射',
  445: 'Windows SMB 文件共享',
  1420: 'Vite / Tauri 前端开发服务',
  3000: 'Node / Web 开发服务',
  3001: 'Node / Web 开发服务',
  4173: 'Vite Preview 预览服务',
  5040: 'Windows Connected Devices 服务',
  5173: 'Vite 开发服务器',
  5174: 'Vite 开发服务器',
  5357: 'Windows WSD 网络发现',
  7680: 'Windows 更新传递优化',
  8000: '本地 HTTP / API 服务',
  8080: '本地 Web / 代理服务',
  41928: 'Quiteer 飞书 OAuth 本地回调',
};

function classifyPort(p: ListeningPortEntry): { kind: PortKind; label: string; hint: string } {
  const cmd = p.command.toLowerCase();
  const isSystemProc =
    p.pid <= 4 ||
    ['system', 'svchost.exe', 'lsass.exe', 'services.exe', 'wininit.exe', 'spoolsv.exe', 'dashost.exe', 'searchindexer.exe', 'smss.exe', 'csrss.exe'].includes(cmd) ||
    [135, 445, 5040, 5357, 7680].includes(p.port);
  const isDevProc =
    ['node.exe', 'node', 'vite', 'electron.exe', 'electron', 'python.exe', 'python3', 'python', 'bun.exe', 'bun', 'deno.exe', 'deno', 'go.exe', 'java.exe', 'javaw.exe', 'ruby.exe', 'php.exe', 'cargo.exe', 'quiteer-desktop.exe', 'caddy.exe', 'nginx.exe', 'redis-server.exe', 'mysqld.exe', 'postgres.exe'].some((k) => cmd.includes(k)) ||
    p.port === 1420 ||
    p.port === 41928 ||
    (p.port >= 3000 && p.port <= 3999) ||
    (p.port >= 5170 && p.port <= 5199) ||
    (p.port >= 8000 && p.port <= 8999) ||
    (p.port >= 9000 && p.port <= 9999);

  const kind: PortKind = isSystemProc ? 'system' : isDevProc ? 'dev' : 'app';
  const label = kind === 'dev' ? '开发进程' : kind === 'system' ? '系统进程' : '应用进程';
  const hint = KNOWN_PORT_HINTS[p.port] ?? (kind === 'system' && p.port >= 49152 ? 'Windows 动态 RPC 端口' : '');
  return { kind, label, hint };
}

const filteredPorts = computed(() => {
  const q = portSearch.value.trim().toLowerCase();
  return ports.value
    .map((port) => {
      const meta = classifyPort(port);
      return { ...port, meta, canTerminate: meta.kind !== 'system' };
    })
    .filter((p) => {
      if (portFilterMode.value === 'dev' && p.meta.kind !== 'dev') return false;
      if (!q) return true;
      return (
        String(p.port).includes(q) ||
        p.command.toLowerCase().includes(q) ||
        p.meta.hint.toLowerCase().includes(q) ||
        String(p.pid).includes(q)
      );
    });
});

async function refreshPorts(): Promise<void> {
  try {
    ports.value = await scanListeningPorts();
  } catch (err) {
    showToast(err instanceof Error ? err.message : String(err));
  }
}

async function handleKillPid(pid: number): Promise<void> {
  try {
    await killProcessByPid(pid);
    showToast(`已终止进程 PID ${pid}`);
    pushNotify('端口雷达已释放进程', `已安全终止进程 PID ${pid}。`);
    await refreshPorts();
  } catch (err) {
    showToast(err instanceof Error ? err.message : String(err));
  }
}

async function refreshInstalledSkills(): Promise<void> {
  installedSkills.value = await listInstalledSkills(projectRoot.value);
}

async function handleInstallSkill(skill: CuratedSkillEntry): Promise<void> {
  if (isInstallingSkill(skill.id)) return;
  installingSkillIds.value = [...installingSkillIds.value, skill.id];
  try {
    await installCuratedSkill(projectRoot.value, skill.source, skill.skillFlag, skillGlobalScope.value);
    await refreshInstalledSkills();
    showToast(`已安装 Skill：${skill.name}`);
    pushNotify('精选 Skill 安装完成', `${skill.name} 已安装。`);
  } catch (err) {
    showToast(err instanceof Error ? err.message : String(err));
  } finally {
    installingSkillIds.value = installingSkillIds.value.filter((id) => id !== skill.id);
  }
}

function handleUninstallSkill(skill: CuratedSkillEntry, installedName: string): void {
  requestConfirm({
    title: `卸载 Skill「${skill.name}」？`,
    message: `将从本机及当前工作区 Skills 目录中移除 ${installedName}，后续可随时重新下载安装。`,
    confirmLabel: '确认卸载',
    danger: true,
    onConfirm: async () => {
      try {
        await uninstallSkill(projectRoot.value, installedName);
        await refreshInstalledSkills();
        showToast(`已卸载 Skill：${skill.name}`);
      } catch (err) {
        showToast(err instanceof Error ? err.message : String(err));
      }
    },
  });
}

const GOLDEN_RULES_TEMPLATE = `# Quiteer Loom 全局协作协议
- 查询项目链接：每次相关提问或追问都调用 pull_source 或 shadow-check pull，引用当次结果。拉取失败时说明原因，历史包仅供人工查档。
- 待办队列：当用户询问「我还有待办不 / 还有什么待办 / 忘了什么 / 下一步做什么」或任务完成准备收尾时，必须优先调用 \`shadow-toolchain\` MCP 的 \`list_todos\` 工具读取 Quiteer Loom 待办队列并如实告知用户；完成后调用 \`update_todo\` 标记 \`done\`。
- 查栈：开局优先跑 \`shadow-check context\`（或 \`get_project_context\`），少翻配置文件。
- 防改崩：动公共模块前跑 \`shadow-check impact <file>\`；多文件重构前先 \`shadow-check snapshot\`。
- 质检：改完 \`.ts/.vue\` 跑 \`shadow-check <files> --fresh\`（或 \`get_diagnostics\`），不跑冷启动全量 \`eslint\`/\`vue-tsc\`/\`prettier\`。
- 零侵入：绝不修改宿主 \`eslint\`/\`tsconfig\` 迁就 AI，不起阻塞的 \`dev\` 服务抢端口。
- 对齐与修 Bug：需求有歧义先给带默认项的选择题；修 Bug 先定位根因再改代码。
- 止损：同一文件同一错误连修 2 次未过，立刻暂停并汇报卡点，严禁原地打转。
`;

function applyGoldenRulesTemplate(): void {
  rulesState.value.content = GOLDEN_RULES_TEMPLATE;
  showToast('已载入全局工程纪律黄金模板');
}

async function loadRules(): Promise<void> {
  rulesState.value = await readProjectRules(projectRoot.value);
  if (!rulesState.value.content.trim()) {
    rulesState.value.content = GOLDEN_RULES_TEMPLATE;
  }
}

async function handleSyncRules(): Promise<void> {
  try {
    const synced = await syncProjectRules(
      projectRoot.value,
      rulesState.value.content,
      selectedRuleTargets.value,
    );
    await loadRules();
    showToast(`已同步规则到 ${synced.length} 个文件`);
    pushNotify('多端 AI 规则同步完成', `已写入：${synced.join('、')}`);
  } catch (err) {
    showToast(err instanceof Error ? err.message : String(err));
  }
}

async function refreshGitSafety(): Promise<void> {
  const project = projectRoot.value.trim();
  if (!project) return;
  try {
    const [wt, snaps] = await Promise.all([
      listGitWorktrees(project),
      listSafetySnapshots(project),
    ]);
    if (project !== projectRoot.value.trim()) return;
    worktrees.value = wt;
    snapshots.value = snaps;
  } catch (err) {
    showToast(err instanceof Error ? err.message : String(err));
  }
}

async function handleCreateSnapshot(): Promise<void> {
  try {
    const snap = await createSafetySnapshot(projectRoot.value, snapshotLabel.value || 'snapshot');
    showToast(`快照已创建 (${snap.sha})`);
    pushNotify('Git 改前安全快照已创建', `标签 ${snap.label} (${snap.sha}) 已保存，未污染提交历史。`);
    await refreshGitSafety();
  } catch (err) {
    showToast(err instanceof Error ? err.message : String(err));
  }
}

async function copyText(key: string, text: string, hintLabel: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    copiedKey.value = key;
    showToast(`已复制：${hintLabel}`);
    window.setTimeout(() => {
      if (copiedKey.value === key) copiedKey.value = null;
    }, 1800);
  } catch {
    showToast('复制失败，请手动选中复制');
  }
}

async function handleWriteConfig(targetPath: string, content: string): Promise<void> {
  try {
    const res = await writeAgentConfig(targetPath, content, projectRoot.value);
    const ruleTarget = targetPath.includes('.codex')
      ? '~/.codex/AGENTS.md'
      : targetPath.includes('.claude')
        ? '~/.claude/CLAUDE.md'
        : targetPath.includes('.gemini')
          ? '~/.gemini/config/rules/quiteer-loom.md'
          : null;
    if (ruleTarget) {
      await syncProjectRules(projectRoot.value, GOLDEN_RULES_TEMPLATE, [ruleTarget]);
    }
    const bakNote = res.backupPath ? '（旧文件已自动备份为 .bak）' : '';
    const ruleNote = ruleTarget ? `，并已同步待办规则至 ${ruleTarget}` : '';
    showToast(`已写入 ${res.writtenPath}${bakNote}${ruleNote}`);
    pushNotify('AI 工具配置写入成功', `${res.writtenPath}${bakNote}${ruleNote}`);
  } catch (err) {
    showToast(err instanceof Error ? err.message : String(err));
  }
}

// 工作区人类待办队列（独立 Tiptap 富文本弹窗 + 剪贴板贴图 + 草稿自动保存）
const todos = ref<WorkspaceTodoItem[]>([]);
const todoFilter = ref<'all' | 'pending' | 'in-progress' | 'done'>('all');
const todoSearch = ref('');
const todoViewKey = 'quiteer-loom:todo-view';
const todoView = ref<TodoViewMode>(localStorage.getItem(todoViewKey) === 'grid' ? 'grid' : 'table');
watch(todoView, view => localStorage.setItem(todoViewKey, view));
const todoModalOpen = ref(false);
const editingTodo = ref<WorkspaceTodoItem | null>(null);
const hasTodoDraft = ref(false);
const lightboxSrc = ref<string | null>(null);
const todoDraftKey = computed(() => `quiteer-loom:todo-draft:${projectRoot.value || 'default'}`);

const filteredTodos = computed(() => {
  const q = todoSearch.value.trim().toLowerCase();
  return todos.value.filter((t) => {
    const okSt = todoFilter.value === 'all' || t.status === todoFilter.value;
    const okQ =
      !q ||
      t.title.toLowerCase().includes(q) ||
      (t.note ?? '').toLowerCase().includes(q) ||
      t.id.toLowerCase().includes(q);
    return okSt && okQ;
  });
});

// 多工作区配置中心（支持选择目录新增工作区，每个工作区聚合多条飞书/蓝湖/MasterGo 链接及版本号备注）
const workspaces = ref<RegisteredWorkspace[]>([]);
const registryReady = ref(false);
const registryError = ref('');
let pendingRegistryRead: Promise<void> | null = null;
const selectedWorkspacePath = ref('');
const feishuSession = ref<FeishuSessionState>({ loggedIn: false });

const fileLocks = ref<FileLockEntry[]>([]);
const branchOverlaps = ref<BranchOverlapEntry[]>([]);
async function refreshShieldState(): Promise<void> {
  const [locks, overlaps] = await Promise.all([
    queryFileLocks(projectRoot.value),
    queryBranchOverlaps(projectRoot.value),
  ]);
  fileLocks.value = locks;
  branchOverlaps.value = overlaps;
}
function handleForceUnlock(file?: string, all = false): void {
  requestConfirm({
    title: all ? '释放全部活跃文件锁？' : `强制解锁 ${file}？`,
    message: '解锁后其他并行 AI 会话可立即修改对应文件，请确认原会话已结束写入。',
    confirmLabel: all ? '全部解锁' : '确认解锁',
    danger: true,
    onConfirm: async () => {
      await unlockFileLock(projectRoot.value, file, all);
      await refreshShieldState();
      showToast(all ? '已释放全部活跃文件锁' : `已强制解锁 ${file}`);
    },
  });
}
const feishuAction = ref<FeishuAction | null>(null);
const feishuProgress = ref<FeishuProgress | null>(null);
const feishuError = ref('');
const recordEditor = ref<{ source: WorkspaceSourceItem; root: string } | null>(null);

async function runFeishuAction(action: FeishuAction, operation?: () => Promise<void>): Promise<void> {
  if (feishuAction.value) return;
  feishuAction.value = action;
  feishuError.value = '';
  try {
    await operation?.();
  } catch (err) {
    feishuError.value = err instanceof Error ? err.message : String(err);
  } finally {
    feishuProgress.value = null;
    feishuSession.value = await getFeishuSessionStatus();
    feishuAction.value = null;
  }
}

function handleStartFeishuQr(): Promise<void> {
  return runFeishuAction('bind', async () => {
    const session = await startRealFeishuQrLogin({ onProgress: step => { feishuProgress.value = step; } });
    showToast(`已绑定飞书账号 ${session.userName || ''}`.trim());
  });
}

function handleInstallFeishuCli(): Promise<void> {
  return runFeishuAction('install', async () => {
    await manageFeishuCli({ action: 'install' });
    showToast('飞书 CLI 已就绪');
  });
}

function handleUninstallFeishuCli(): void {
  const target = feishuSession.value.cliInstallation;
  if (!target || target.source === 'external' || feishuAction.value) return;
  const info = target.source === 'npm' ? '这会移除 npm 全局安装的飞书 CLI，其他使用它的程序也会受到影响。' : '这会移除工作台安装的飞书 CLI。';
  requestConfirm({
    title: '卸载飞书 CLI？',
    message: info + '登录配置和已拉取的表格版本会保留，之后可在这里重新安装。',
    confirmLabel: '确认卸载',
    danger: true,
    onConfirm: () => runFeishuAction('uninstall', async () => {
      const result = await manageFeishuCli({ action: 'uninstall', expected: target.executable });
      showToast(result.removed ? '已卸载飞书 CLI' : '这份飞书 CLI 已被移除');
    }),
  });
}

function handleLogoutFeishu(): void {
  requestConfirm({
    title: '退出飞书登录？',
    message: '将清除本地保存的飞书登录会话，退出后 Harness 拉取或回填飞书表格前需要重新扫码。',
    confirmLabel: '确认退出',
    danger: true,
    onConfirm: () => runFeishuAction('logout', async () => {
      await logoutFeishu();
      showToast('已退出飞书登录');
    }),
  });
}
const sourceKindFilter = ref<'all' | WorkspaceSourceKind>('all');
const documentInspector = ref<WorkspaceSourceItem | null>(null);
const sourceKindOptions = (['feishu-table', 'api-doc', 'scenario', 'lanhu', 'mastergo'] as const)
  .map(value => ({ value, label: sourceKindLabel(value) }));
const sourceFormOpen = ref(false);
const sourceSaving = ref(false);
const sourceSaveError = ref('');
const editingSourceAlias = ref<string | null>(null);
const externalLinkIcon = {
  width: 24,
  height: 24,
  body: '<g fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 3h6v6m0-6L10 14"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/></g>',
};
const sourceDraft = ref<WorkspaceSourceItem>({
  alias: '',
  label: '',
  kind: 'feishu-table',
  pluginId: 'quiteer-plugin-feishu-tables',
  url: '',
  releaseVersion: '',
});

const selectedWorkspace = computed(
  () => workspaces.value.find((w) => w.path === selectedWorkspacePath.value) ?? workspaces.value[0],
);
const workspaceSelectItems = computed(() =>
  workspaces.value.map((ws) => ({
    value: ws.path,
    label: `${ws.name} (${workspaceFolders(ws).length})`,
  })),
);
const activeFolderSelectItems = computed(() =>
  activeWorkspace.value
    ? workspaceFolders(activeWorkspace.value).map((folder) => ({
        value: folder,
        label: `${folderBasename(folder)}${folder === activeWorkspace.value?.path ? ' · 主' : ''}`,
      }))
    : [],
);
const pluginWorkspaceSelectItems = computed(() =>
  workspaces.value.map((ws) => ({
    value: ws.path,
    label: `${ws.name}${isWorkspaceActive(ws) ? ' (当前激活)' : ''}`,
  })),
);
const activeWorkspace = computed(() =>
  workspaces.value.find((w) => workspaceFolders(w).includes(projectRoot.value.trim())),
);
watch(selectedWorkspacePath, () => {
  documentInspector.value = null;
  sourceFormOpen.value = false;
  sourceSaveError.value = '';
});
const workspaceNameDraft = ref('');
watch(
  selectedWorkspace,
  (ws) => {
    workspaceNameDraft.value = ws?.name ?? '';
  },
  { immediate: true },
);

function workspaceFolders(ws: RegisteredWorkspace): string[] {
  const base = Array.isArray(ws.folders) ? ws.folders.filter(Boolean) : [];
  return base.includes(ws.path) ? base : [ws.path, ...base];
}

function isWorkspaceActive(ws: RegisteredWorkspace): boolean {
  const cur = projectRoot.value.trim();
  return Boolean(cur) && workspaceFolders(ws).includes(cur);
}

function folderBasename(p: string): string {
  return p.split(/[\\/]/).filter(Boolean).pop() || p;
}

const filteredWorkspaceSources = computed(() => {
  const list = selectedWorkspace.value?.sources ?? [];
  return list.filter(source => sourceKindFilter.value === 'all' || source.kind === sourceKindFilter.value);
});

function sourceKindLabel(kind: WorkspaceSourceKind): string {
  if (kind === 'api-doc') return '接口文档';
  if (kind === 'scenario') return '自定义场景';
  if (kind === 'feishu-table') return '飞书表格';
  if (kind === 'lanhu') return '蓝湖原型';
  if (kind === 'mastergo') return 'MasterGo';
  return '自定义';
}

function defaultPluginForKind(kind: WorkspaceSourceKind): string {
  if (kind === 'api-doc' || kind === 'scenario') return 'builtin-document';
  if (kind === 'feishu-table') return 'quiteer-plugin-feishu-tables';
  if (kind === 'lanhu') return 'quiteer-plugin-lanhu';
  if (kind === 'mastergo') return 'quiteer-plugin-mastergo';
  return 'custom-plugin';
}

function initWorkspaces(): Promise<void> {
  return pendingRegistryRead ??= readWorkspaces().finally(() => { pendingRegistryRead = null; });
}

async function readWorkspaces(): Promise<void> {
  registryReady.value = false;
  registryError.value = '';
  let saved;
  try { saved = await loadWorkspacesRegistry(); }
  catch (err) { registryError.value = String(err); return; }
  workspaces.value = saved;
  registryReady.value = true;
  if (!saved.some(ws => ws.path === selectedWorkspacePath.value)) {
    selectedWorkspacePath.value = saved.find(ws => ws.id === selectedWorkspacePath.value)?.path ?? saved.find(isWorkspaceActive)?.path ?? saved[0]?.path ?? '';
  }
  if (saved.length === 0) {
    projectRoot.value = '';
    localStorage.removeItem('quiteer_last_project');
    health.value = null;
  }
}

async function persistWorkspaces(): Promise<void> {
  try { workspaces.value = await saveWorkspacesRegistry(workspaces.value); }
  catch (err) { await initWorkspaces(); showToast(`工作区保存失败，${String(err)}`); throw err; }
}

async function handlePickWorkspaceDir(): Promise<void> {
  const picked = await pickWorkspaceDirectory(projectRoot.value).catch(error => { showToast(String(error)); return null; });
  if (!picked || picked.cancelled || !picked.path) return;
  const existing = workspaces.value.find((w) => workspaceFolders(w).includes(picked.path!));
  if (existing) {
    selectedWorkspacePath.value = existing.path;
    showToast(`目录已属于工作区「${existing.name}」，已为你选中`);
    return;
  }
  const ws: RegisteredWorkspace = {
    id: `ws-${Date.now().toString(36)}`,
    name: picked.name || folderBasename(picked.path),
    path: picked.path,
    folders: [picked.path],
    sources: [],
  };
  workspaces.value.unshift(ws);
  selectedWorkspacePath.value = ws.path;
  await persistWorkspaces();
  showToast(`已创建工作区：${ws.name}`);
}

async function handleSaveWorkspaceName(): Promise<void> {
  const ws = selectedWorkspace.value;
  if (!ws) return;
  const nextName = workspaceNameDraft.value.trim();
  if (!nextName || nextName === ws.name) {
    workspaceNameDraft.value = ws.name;
    return;
  }
  ws.name = nextName;
  await persistWorkspaces();
  showToast(`工作区名称已更新为「${nextName}」`);
}

async function handleAddWorkspaceFolder(): Promise<void> {
  const ws = selectedWorkspace.value;
  if (!ws) return;
  const picked = await pickWorkspaceDirectory(projectRoot.value).catch(error => { showToast(String(error)); return null; });
  if (!picked || picked.cancelled || !picked.path) return;
  const folders = workspaceFolders(ws);
  if (folders.includes(picked.path)) {
    showToast('该文件夹已在当前工作区中');
    return;
  }
  ws.folders = [...folders, picked.path];
  await persistWorkspaces();
  showToast(`已添加源文件夹：${folderBasename(picked.path)}`);
}

async function handleSetPrimaryFolder(folderPath: string): Promise<void> {
  const ws = selectedWorkspace.value;
  if (!ws || ws.path === folderPath) return;
  const folders = workspaceFolders(ws);
  ws.path = folderPath;
  ws.folders = folders.includes(folderPath) ? folders : [folderPath, ...folders];
  await persistWorkspaces();
  if (isWorkspaceActive(ws)) {
    projectRoot.value = folderPath;
    localStorage.setItem('quiteer_last_project', folderPath);
    void connectAndStart();
    void refreshTodos();
    void refreshShieldState();
  }
  showToast(`已将「${folderBasename(folderPath)}」设为主要文件夹`);
}

function handleRemoveWorkspaceFolder(folderPath: string): void {
  const ws = selectedWorkspace.value;
  if (!ws) return;
  const folders = workspaceFolders(ws);
  if (folders.length <= 1) {
    showToast('工作区至少需要保留一个源文件夹，如需删除请移除整个工作区');
    return;
  }
  requestConfirm({
    title: `移除源文件夹「${folderBasename(folderPath)}」？`,
    message: '仅从当前工作区的源文件夹列表中移除，不会删除磁盘上的任何文件。',
    confirmLabel: '确认移除',
    danger: true,
    onConfirm: async () => {
      const remaining = folders.filter((f) => f !== folderPath);
      ws.folders = remaining;
      if (ws.path === folderPath) {
        ws.path = remaining[0];
      }
      if (projectRoot.value.trim() === folderPath) {
        projectRoot.value = ws.path;
        localStorage.setItem('quiteer_last_project', ws.path);
        void connectAndStart();
      }
      await persistWorkspaces();
      showToast(`已移除源文件夹：${folderBasename(folderPath)}`);
    },
  });
}

function switchTopbarWorkspace(path: string): void {
  const ws = workspaces.value.find((w) => w.path === path);
  if (ws) activateWorkspace(ws);
}

function switchTopbarFolder(folderPath: string): void {
  if (!folderPath.trim()) return;
  projectRoot.value = folderPath;
  const owner = workspaces.value.find(ws => workspaceFolders(ws).includes(folderPath));
  if (owner) selectedWorkspacePath.value = owner.path;
  localStorage.setItem('quiteer_last_project', folderPath);
  void connectAndStart();
  void refreshTodos();
  void refreshShieldState();
}

function activateWorkspace(ws: RegisteredWorkspace): void {
  projectRoot.value = ws.path;
  localStorage.setItem('quiteer_last_project', ws.path);
  selectedWorkspacePath.value = ws.path;
  showToast(`已切换当前激活工作区：${ws.name}`);
  void connectAndStart();
  void refreshTodos();
  void refreshShieldState();
}

async function handleDeleteWorkspace(target: RegisteredWorkspace): Promise<void> {
  requestConfirm({
    title: `移除工作区「${target.name}」？`,
    message: `移除目录 ${target.path} 的工作区登记及关联链接。宿主目录和待办将保留。`,
    confirmLabel: '确认移除',
    danger: true,
    onConfirm: async () => {
      workspaces.value = workspaces.value.filter((w) => w.path !== target.path);
      if (selectedWorkspacePath.value === target.path) {
        selectedWorkspacePath.value = workspaces.value[0]?.path ?? '';
      }
      if (target && isWorkspaceActive(target)) {
        projectRoot.value = workspaces.value[0]?.path ?? '';
        if (projectRoot.value) localStorage.setItem('quiteer_last_project', projectRoot.value);
        else localStorage.removeItem('quiteer_last_project');
      }
      await persistWorkspaces();
      showToast('已移除该工作区配置');
    },
  });
}

function openNewSourceForm(): void {
  sourceSaveError.value = '';
  editingSourceAlias.value = null;
  sourceDraft.value = {
    alias: '',
    label: '',
    kind: 'feishu-table',
    pluginId: 'quiteer-plugin-feishu-tables',
    url: '',
    releaseVersion: '',
  };
  sourceFormOpen.value = true;
}

function openEditSourceForm(src: WorkspaceSourceItem): void {
  sourceSaveError.value = '';
  editingSourceAlias.value = src.alias;
  sourceDraft.value = { ...src };
  sourceFormOpen.value = true;
}

function closeSourceForm(): void {
  if (!sourceSaving.value) sourceFormOpen.value = false;
}

async function handleOpenSource(source: WorkspaceSourceItem): Promise<void> {
  try {
    await openWorkspaceSourceLink(source.url);
  } catch (error) {
    showToast(`打开链接失败：${error instanceof Error ? error.message : String(error)}`);
  }
}

async function handleSaveSource(): Promise<void> {
  const ws = selectedWorkspace.value;
  if (!ws || sourceSaving.value) return;
  sourceSaveError.value = '';
  const url = sourceDraft.value.url.trim();
  if (!url) {
    sourceSaveError.value = '请填写来源链接';
    return;
  }
  const alias = sourceDraft.value.alias.trim() || `${sourceDraft.value.kind}-${Date.now().toString(36).slice(-4)}`;
  const item: WorkspaceSourceItem = {
    ...sourceDraft.value,
    alias,
    label: sourceDraft.value.label.trim() || alias,
    pluginId: sourceDraft.value.pluginId.trim() || defaultPluginForKind(sourceDraft.value.kind),
    url,
    releaseVersion: sourceDraft.value.releaseVersion.trim() || '未标注版本',
  };
  const targetKey = editingSourceAlias.value ?? alias;
  sourceSaving.value = true;
  try {
    const saved = await saveWorkspaceSource(ws.path, item, editingSourceAlias.value || undefined);
    const idx = ws.sources.findIndex((source) => source.alias === targetKey);
    if (idx >= 0) ws.sources[idx] = item;
    else ws.sources.unshift(item);
    if (saved) ws.sources = saved;
    else await persistWorkspaces();
    sourceFormOpen.value = false;
    showToast(`已保存到工作区「${ws.name}」：${item.label}`);
  } catch (error) {
    sourceSaveError.value = error instanceof Error ? error.message : String(error);
  } finally {
    sourceSaving.value = false;
  }
}

const pullingFeishuSource = ref('');

async function handlePullFeishuSource(source: WorkspaceSourceItem): Promise<void> {
  const workspace = selectedWorkspace.value;
  if (!workspace || pullingFeishuSource.value) return;
  pullingFeishuSource.value = source.alias;
  try {
    await pullWorkspaceSource(workspace.path, source.alias);
    await refreshPluginsAndTasks();
    showToast(`已拉取「${source.label}」，已刷新下方任务包列表`);
  } catch (error) {
    showToast(`飞书拉取失败：${error instanceof Error ? error.message : String(error)}`);
  } finally {
    pullingFeishuSource.value = '';
  }
}

async function handleDeleteSource(alias: string): Promise<void> {
  const ws = selectedWorkspace.value;
  if (!ws) return;
  requestConfirm({
    title: `删除外部链接「${alias}」？`,
    message: `将从工作区「${ws.name}」的 sources.json 中移除该链接，移除后 Harness 将无法按此别名拉取。`,
    confirmLabel: '确认删除',
    danger: true,
    onConfirm: async () => {
      await removeWorkspaceSource(ws.path, alias);
      ws.sources = ws.sources.filter((s) => s.alias !== alias);
      if (!isTauriRuntime()) await persistWorkspaces();
      showToast(`已移除链接 ${alias}`);
    },
  });
}

const todoError = ref('');
const todoReadError = ref('');
let todoReadGeneration = 0;
async function refreshTodos(): Promise<void> {
  hasTodoDraft.value = Boolean(localStorage.getItem(todoDraftKey.value));
  if (!projectRoot.value.trim()) {
    todos.value = [];
    return;
  }
  const target = projectRoot.value;
  const generation = ++todoReadGeneration;
  let list;
  try { list = await queryWorkspaceTodos(target); }
  catch (err) { if (target === projectRoot.value && generation === todoReadGeneration) todoReadError.value = `待办读取失败，${String(err)}`; return; }
  if (target !== projectRoot.value || generation !== todoReadGeneration) return;
  todoReadError.value = '';
  todos.value = list;
  void dbSyncTodos(projectRoot.value, list);
}

function openCreateTodoModal(): void {
  todoError.value = '';
  editingTodo.value = null;
  todoModalOpen.value = true;
}

function openEditTodoModal(todo: WorkspaceTodoItem): void {
  todoError.value = '';
  editingTodo.value = todo;
  todoModalOpen.value = true;
}

async function handleTodoModalSubmit(payload: TodoSubmission): Promise<boolean> {
  const project = projectRoot.value;
  if (!project.trim()) {
    showToast('请先选择或新建一个工作区目录');
    return false;
  }
  try {
    if (!health.value) {
      await connectAndStart();
    }
    if (payload.id) {
      await editWorkspaceTodoItem(project, { ...payload, id: payload.id });
      showToast(`已更新待办 ${payload.id}`);
    } else {
      await createWorkspaceTodo(project, payload);
      showToast('已创建工作区待办，Harness 空闲时将自动感知');
    }
    if (project === projectRoot.value) await refreshTodos();
    return true;
  } catch (err) {
    if (project === projectRoot.value) todoError.value = `待办保存失败，${err instanceof Error ? err.message : String(err)}`;
    return false;
  }
}

async function handleToggleTodoStatus(todo: WorkspaceTodoItem): Promise<void> {
  const nextStatus = todo.status === 'done' ? 'pending' : 'done';
  const project = projectRoot.value;
  try {
    await editWorkspaceTodoItem(project, { id: todo.id, expectedRevision: todo.revision, status: nextStatus });
    if (project === projectRoot.value) await refreshTodos();
  } catch (err) { showToast(String(err)); }
}

async function handleDeleteTodo(id: string): Promise<void> {
  const project = projectRoot.value;
  requestConfirm({
    title: `删除待办 ${id}？`,
    message: '将从当前工作区移除该待办，可以在「操作记录」中恢复。',
    confirmLabel: '确认删除',
    danger: true,
    onConfirm: async () => {
      if (project !== projectRoot.value) return;
      await removeWorkspaceTodoItem(project, id);
      if (project !== projectRoot.value) return;
      todos.value = todos.value.filter((t) => t.id !== id);
      showToast(`已删除待办 ${id}`);
    },
  });
}

const pageDetails: Record<string, { title: string; description: string }> = {
  cockpit: { title: '托管驾驶舱', description: 'Agent 调用、诊断趋势和跨会话文件锁' },
  toolchain: { title: '项目诊断', description: '守护进程与当前仓库的诊断结果' },
  'shadow-engine': { title: '构建与开发服务', description: '在隔离的影子目录运行当前仓库' },
  workspaces: { title: '工作区配置', description: '按项目组织仓库与主要目录' },
  history: { title: '操作记录', description: '查看本机操作，导出记录或恢复历史数据' },
  todos: { title: '工作区待办', description: '任务、截图与处理进度' },
  'plugins-hub': { title: '插件与任务包', description: '管理外部来源，将需求整理为可派发的任务包' },
  'port-radar': { title: '端口与进程', description: '查看本机监听端口和占用端口的进程' },
  'skills-hub': { title: '精选 Skills', description: '管理技能安装范围与上下文占用' },
  'git-safety': { title: 'Git 安全', description: '管理当前仓库的安全快照与工作树' },
  setup: { title: '接入 AI 工具', description: '选择集成能力，写入时会备份原配置' },
};
const currentDetailTitle = computed(() => pageDetails[activeTab.value]?.title ?? '工作台');
const currentPageDescription = computed(() => {
  if (activeTab.value !== 'overview') return pageDetails[activeTab.value]?.description;
  const workspace = activeWorkspace.value?.name;
  const project = folderBasename(projectRoot.value);
  return [workspace, project !== workspace ? project : ''].filter(Boolean).join(' / ') || '尚未选择工作区';
});

const cameFromOverview = ref(false);

function switchTab(id: string, fromOverview = false): void {
  if (id !== 'overview' && !Object.hasOwn(pageDetails, id)) return;
  cameFromOverview.value = id !== 'overview' && fromOverview;
  activeTab.value = id;
  if (id === 'shadow-engine') void refreshDevState();
  if (id === 'todos') void refreshTodos();
  if (id === 'cockpit') void refreshShieldState();
  if (id === 'workspaces') void initWorkspaces().then(() => refreshWorkspaceFoldersHealth(selectedWorkspace.value));
  if (id === 'plugins-hub') {
    if (workspaces.value.length === 0) {
      void initWorkspaces().then(() => refreshPluginsAndTasks());
    } else {
      void refreshPluginsAndTasks();
    }
  }
  if (id === 'port-radar') void refreshPorts();
  if (id === 'skills-hub') void refreshInstalledSkills();
  if (id === 'setup') void loadRules();
  if (id === 'git-safety') void refreshGitSafety();
}

let preferencesReady = false;
const loadPreference: Array<(saved: Record<string, string>) => void> = [];
function remember<T>(key: string, model: Ref<T>, valid: (value: T) => boolean = () => true) {
  const initial = JSON.stringify(model.value);
  loadPreference.push(saved => {
    try {
      const value = JSON.parse(saved[key] ?? initial);
      if (typeof value === typeof model.value && valid(value)) model.value = value;
    } catch { /* Keep the default for obsolete preferences. */ }
  });
  watch(model, value => {
    if (preferencesReady) void dbSetSetting(key, JSON.stringify(value)).catch(err => showToast(String(err)));
  }, { deep: true, flush: 'sync' });
}
remember('activeTab', activeTab, value => value === 'overview' || Boolean(pageDetails[value]));
remember('sidebarOpen', sidebarOpen);
remember('activeAgent', activeAgent, id => agentGuides.value.some(guide => guide.id === id));
remember('selectedWorkspace', selectedWorkspacePath);
remember('expandedGroups', expandedNavGroups, Array.isArray);
remember('todoView', todoView, value => ['table','grid'].includes(value));
remember('todoFilter', todoFilter);
remember('sourceFilter', sourceKindFilter);
remember('taskView', taskViewMode);
remember('retention', retentionCap, value => Number.isInteger(value) && value >= 1 && value <= 20);
remember('skillGlobal', skillGlobalScope);
remember('portFilter', portFilterMode);
remember('integrationToggles', integrationToggles, value => value && typeof value === 'object');
remember('ruleTargets', selectedRuleTargets, Array.isArray);
watch(projectRoot, value => {
  if (preferencesReady) void dbSetSetting('last_project', value).catch(err => showToast(String(err)));
}, { flush: 'sync' });

const themeRevision = ref(0);
async function loadPreferences(restoreTheme = false) {
  const dbSettings = await dbGetAllSettings();
  preferencesReady = false;
  for (const apply of loadPreference) apply(dbSettings);
  if (restoreTheme || dbSettings.notify === '0' || dbSettings.notify === '1') {
    notificationsEnabled.value = dbSettings.notify !== '0';
    localStorage.setItem('quiteer_notify', notificationsEnabled.value ? '1' : '0');
  }
  if (!urlParams.has('project') && (restoreTheme || typeof dbSettings.last_project === 'string')) {
    projectRoot.value = dbSettings.last_project === '/path/to/your-vue-desktop-app' ? '' : dbSettings.last_project || '';
  }
  if (restoreTheme) {
    const theme = storedDesktopTheme(dbSettings.desktopTheme) || defaultDesktopTheme(dbSettings.theme);
    if (theme !== storedDesktopTheme(localStorage.getItem(themeKey))) {
      localStorage.setItem(themeKey, theme);
      themeRevision.value++;
    }
  }
  preferencesReady = true;
}
async function refreshRestoredData(kind: string) {
  if (kind === 'preferences') { await loadPreferences(true); switchTab(activeTab.value); }
  if (kind === 'workspaces' || kind === 'sources') await initWorkspaces();
  if (kind === 'todos') await refreshTodos();
}
onMounted(async () => {
  try { await loadPreferences(); } catch (err) { showToast(`读取工作台设置失败，${String(err)}`); preferencesReady = true; }
  await initWorkspaces();
  if (!projectRoot.value.trim() && workspaces.value.length > 0) {
    projectRoot.value = workspaces.value[0].path;
    localStorage.setItem('quiteer_last_project', projectRoot.value);
  }
  autoHarness.start();
  if (activeTab.value !== 'overview') switchTab(activeTab.value);
  unlistenTray = await listenTrayEvents({
    onConfirmHide: () => requestConfirm({
      title: '收进系统托盘？', message: '点击托盘菜单的「打开主工作台」可返回，选择「退出 Quiteer Loom」可关闭应用。',
      confirmLabel: '收进托盘', cancelLabel: '留在工作台', onConfirm: hideMainToTray,
    }),
    onQuickScan: () => void runLintNow(),
    onQuickSnapshot: () => void handleCreateSnapshot(),
    onNavigate: (tab, project) => {
      if (project && project !== projectRoot.value) switchTopbarFolder(project);
      if (tab === 'updates') desktopUpdater.value?.show();
      else if (tab) switchTab(tab);
    },
  });
  installedAgents.value = await detectInstalledAgents();
  runtimePrereqs.value = await detectRuntimePrereqs();
  void triggerSelfCheck(false);
  void runFeishuAction('check');
  if (projectRoot.value.trim()) {
    installedSkills.value = await listInstalledSkills(projectRoot.value);
    void refreshTodos();
    const historyProject = projectRoot.value;
    const historyEvents = await dbQueryTelemetryHistory(historyProject, 60);
    if (historyProject === projectRoot.value && historyEvents.length > 0 && !telemetry.value) {
      const byCaller = Object.create(null) as TelemetrySnapshot['byCaller'];
      for (const event of historyEvents) {
        byCaller[event.caller] = (byCaller[event.caller] ?? 0) + 1;
      }
      telemetry.value = {
        totalCalls: historyEvents.length,
        totalTokensSaved: historyEvents.reduce((s, e) => s + (e.estimatedTokensSaved || 0), 0),
        avgLatencyMs: Math.round(historyEvents.reduce((total, event) => total + event.durationMs, 0) / historyEvents.length),
        byCaller,
        acceptanceReady: false,
        loopAlerts: [],
        convergenceHistory: [],
        recentEvents: historyEvents,
      };
    }
  }
  if (projectRoot.value.trim()) {
    await connectAndStart();
  }
  pollTimer = window.setInterval(() => void pollLiveCockpit(), 4000);
});

async function pollLiveCockpit(): Promise<void> {
  if (!observingDaemon || loading.value || scanning.value || pollInFlight || document.hidden) return;
  pollInFlight = true;
  const target = projectRoot.value;
  try {
    const [h, tel, result] = await Promise.all([queryDaemonHealth(target), queryTelemetry(target), queryDiagnostics(target)]);
    if (target !== projectRoot.value) return;
    health.value = h;
    diagResult.value = result;
    void refreshDevState();
    telemetry.value = tel;
    errorMsg.value = null;
    if (tel?.recentEvents?.length) {
      void dbSyncTelemetry(projectRoot.value, tel.recentEvents);
    }
    await updateTrayStatus(
      diagnosticNotice.value || `${h.summary.errorCount} 错误 · 省 ${formatTokens(tel.totalTokensSaved)} Tokens`,
    );

    // 精准通知 1：从有错收敛到 0 错误（可验收）
    if (lastErrorCount !== null && lastErrorCount > 0 && !diagnosticNotice.value && h.summary.errorCount === 0) {
      pushNotify('Quiteer Loom · 全量错误已清零', 'AI 本轮修改已收敛至 0 错误，可以验收了。');
    }
    lastErrorCount = diagnosticNotice.value ? null : h.summary.errorCount;

    // 精准通知 2：检测到 Agent 死循环卡死 >= 3 次
    const topAlert = tel.loopAlerts[0];
    if (topAlert) {
      const sig = `${topAlert.file}:${topAlert.code}:${topAlert.repeatCount}`;
      if (sig !== lastLoopSignature) {
        lastLoopSignature = sig;
        pushNotify(
          'AI 卡死预警 · 建议人工介入',
          `${topAlert.lastCaller} 在 ${topAlert.file} [${topAlert.code}] 已连续重复 ${topAlert.repeatCount} 次未修复。`,
        );
      }
    }
  } catch (err) {
    if (target === projectRoot.value) { health.value = null; diagResult.value = null; telemetry.value = null; errorMsg.value = String(err); await updateTrayStatus('未连接守护进程'); }
  } finally {
    pollInFlight = false;
  }
}

onUnmounted(() => {
  unlistenTray?.();
  if (pollTimer !== null) window.clearInterval(pollTimer);
});

const portColumns: TableColumn<(typeof filteredPorts.value)[number]>[] = [
  { accessorKey: 'port', header: '端口' },
  { accessorKey: 'command', header: '进程名' },
  { accessorKey: 'meta', header: '分类 / 说明' },
  { accessorKey: 'pid', header: 'PID' },
  { accessorKey: 'address', header: '监听地址' },
  { accessorKey: 'canTerminate', header: '操作' },
];

const sourceColumns: TableColumn<WorkspaceSourceItem>[] = [
  { accessorKey: 'label', header: '名称' },
  { accessorKey: 'kind', header: '类型' },
  { accessorKey: 'releaseVersion', header: '版本' },
  { accessorKey: 'alias', header: '别名' },
  { accessorKey: 'url', header: '操作', align: 'end' },
];
</script>

<template>
  <SConfigProvider :key="themeRevision" persist-theme :toast="{ position: 'bottom-right' }">
  <SAppShell
    class="desktop-shell"
    :ui="{ header: 'desktop-topbar', layoutContent: 'desktop-canvas' }"
    mode="sidebar"
    expand-strategy="keep"
    v-model:open="sidebarOpen"
    :model-value="activeTab"
    :items="appShellMenuItems"
    :menu-props="appShellMenuProps"
    :breadcrumb-visible="false"
    :trigger-visible="false"
    :layout-props="{
      sidebarWidth: 208,
      headerVisible: true,
      tabVisible: false,
      footerVisible: false,
      scrollBehavior: 'content',
    }"
    @update:model-value="(val) => { if (!String(val).startsWith('group:')) switchTab(String(val)); }"
  >
    <template #logo>
      <svg class="brand-logo" viewBox="0 0 40 40" aria-label="Quiteer Loom Logo">
        <rect width="40" height="40" rx="10" class="brand-logo-surface" />
        <circle cx="21.5" cy="20.5" r="9.5" fill="none" class="brand-logo-accent" stroke-width="3.6" />
        <line x1="25" y1="24" x2="31" y2="30" class="brand-logo-accent" stroke-width="3.6" stroke-linecap="round" />
        <circle cx="19" cy="18.5" r="9.5" fill="none" stroke="currentColor" stroke-width="3.6" />
        <line x1="22.5" y1="22" x2="28.5" y2="28" stroke="currentColor" stroke-width="3.6" stroke-linecap="round" />
      </svg>
    </template>

    <template #title>
      <div class="brand-lockup">
        <span class="brand-title">Quiteer Loom</span>
        <span class="brand-sub inline-group">
          {{ isTauriRuntime() ? '本地工作台' : '浏览器预览' }}
        </span>
      </div>
    </template>

    <template #sidebar-start>
      <div class="sidebar-navigation-heading" :class="{ 'is-collapsed': !sidebarOpen }">
        <span v-if="sidebarOpen" class="sidebar-caption">当前工作区</span>
        <SLayoutTrigger aria-label="展开或收起侧栏" title="展开或收起侧栏" />
      </div>
      <div v-if="sidebarOpen" class="sidebar-settings">
        <SSelect v-if="workspaces.length"
          :model-value="activeWorkspace?.path ?? ''" :items="workspaceSelectItems"
          size="sm" placeholder="选择工作区" class="full-width"
          :trigger-props="{ 'aria-label': '选择工作区' }"
          @update:model-value="(val) => val && switchTopbarWorkspace(String(val))"
        />
        <SButton v-else-if="registryError" variant="outline" size="sm" @click="initWorkspaces">重试读取工作区</SButton>
        <SButton v-else variant="outline" size="sm" :disabled="!registryReady" @click="handlePickTopbarDir">
          {{ registryReady ? '新建工作区' : '正在读取工作区…' }}
        </SButton>
        <SSeparator />
      </div>
    </template>

    <template #sidebar-end>
      <div v-if="sidebarOpen" class="sidebar-settings">
        <SSeparator />
        <div class="sidebar-setting">
          <span>桌面通知</span>
          <SSwitch :model-value="notificationsEnabled" :control-props="{ 'aria-label': '系统通知' }"
            size="sm" @update:model-value="toggleNotifications" />
        </div>
        <DesktopThemeControls />
      </div>
    </template>

    <template #header-start>
      <SLayoutTrigger class="mobile-sidebar-trigger" aria-label="打开导航" title="打开导航" />
    </template>
    <template #header>
      <DesktopPageHeader :title="currentDetailTitle" :description="currentPageDescription" />
    </template>
    <template #header-end>
      <DesktopUpdater v-if="isTauriRuntime()" ref="desktopUpdater" />
      <div class="shell-actions">
        <SButton v-if="activeTab === 'overview'" variant="outline" size="sm" @click="switchTab('setup', true)">接入 AI 工具</SButton>
        <SSelect v-if="activeWorkspace"
          :model-value="projectRoot" :items="activeFolderSelectItems"
          size="sm" class="repository-select" :title="projectRoot" placeholder="选择仓库"
          :trigger-props="{ 'aria-label': '选择仓库' }"
          @update:model-value="(val) => val && switchTopbarFolder(String(val))"
        />
        <SButton v-if="projectRoot" variant="ghost" size="sm" :disabled="loading"
          @click="connectAndStart">{{ loading ? '连接中…' : health ? '同步' : '连接' }}</SButton>
        <SButton v-if="cameFromOverview" variant="ghost" size="sm" @click="switchTab('overview')">返回工作台</SButton>
      </div>
    </template>

      <SAlert v-if="registryError" title="工作区读取失败" :description="registryError" color="warning" role="alert">
        <SButton size="sm" variant="outline" @click="initWorkspaces">重新读取</SButton>
      </SAlert>
      <WorkspaceOverview v-if="activeTab === 'overview'"
        :project="folderBasename(projectRoot)"
        :diagnostic-notice="diagnosticNotice" :check-error="selfCheckError" :health="health" :telemetry="telemetry" :todos="todos" :checks="selfCheck" :connecting="loading"
        @pick="handlePickTopbarDir" @connect="connectAndStart" @recheck="triggerSelfCheck(true)"
        @navigate="(id) => switchTab(id, true)"
      />

      <!-- 0. AI 托管驾驶舱详情页 -->
      <CockpitPanel v-else-if="activeTab === 'cockpit'" :telemetry="telemetry" :project-root="projectRoot"
        :file-locks="fileLocks" :branch-overlaps="branchOverlaps"
        @refresh-activity="pollLiveCockpit" @refresh-locks="refreshShieldState" @unlock="handleForceUnlock"
      />

      <OperationHistory v-else-if="activeTab === 'history'" :project-root="projectRoot" @request-confirm="requestConfirm" @restored="refreshRestoredData" />
      <section v-else-if="activeTab === 'toolchain'" class="page-content">
        <SCard :scrollable="false" :header-props="{ class: 'panel-heading' }">
          <template #header>
            <div>
              <h2 class="panel-title">项目守护进程</h2>
              <div class="muted">
                {{ health ? `运行中 · PID ${health.pid} · Socket ${health.socketPath}` : '尚未连接守护进程；选择真实项目目录后点击右侧按钮启动。' }}
              </div>
            </div>
            <div class="inline-group">
              <STag :color="health ? 'primary' : 'accent'" variant="soft" size="sm">{{ health ? '已就绪' : '未连接' }}</STag>
              <SButton color="primary" size="sm" :disabled="loading || !projectRoot.trim()" @click="connectAndStart">
                {{ loading ? '启动中...' : health ? '重新同步' : '启动守护进程' }}
              </SButton>
              <SButton v-if="health" variant="pure" size="sm" @click="runLintNow">增量 Lint</SButton>
              <SButton v-if="health" variant="pure" size="sm" @click="requestConfirm({ title: '停止守护进程？', message: '将停止当前项目或工作区的后台守护进程。', confirmLabel: '停止', onConfirm: stopCurrentDaemon })">停止</SButton>
            </div>
          </template>
        </SCard>

        <SAlert v-if="errorMsg" color="warning" variant="soft" title="守护进程连接提示" :description="errorMsg" />

        <SAlert v-if="preflight" color="primary" variant="soft" title="项目环境体检（Preflight）">
          <div class="tip-body">
            栈识别：
            <strong>{{ [preflight.hasVue && 'Vue', preflight.hasElectron && 'Electron', preflight.hasTauri && 'Tauri'].filter(Boolean).join(' + ') || 'TypeScript' }}</strong>
            · ESLint 模式：<code>{{ preflight.eslintMode }}</code>
            · 类型检查通道：<strong>{{ preflight.recommendedTypecheck }}</strong>
          </div>
        </SAlert>

        <div v-if="health" class="tiles-grid">
          <SCard :scrollable="false">
            <div class="muted">快通道 Lint</div>
            <div class="metric-value"><span class="mini-dot" />{{ health.engines.lint.name }}</div>
            <div class="muted">{{ health.engines.lint.status }}</div>
          </SCard>
          <SCard :scrollable="false">
            <div class="muted">热通道 Typecheck</div>
            <div class="metric-value"><span class="mini-dot" />{{ health.engines.typecheck.name }}</div>
            <div class="muted">{{ health.engines.typecheck.detail ?? health.engines.typecheck.status }}</div>
          </SCard>
          <SCard :scrollable="false">
            <div class="muted">诊断汇总</div>
            <div class="metric-value">{{ diagnosticNotice || `${health.summary.errorCount} 错误 · ${health.summary.warningCount} 警告` }}</div>
            <div class="muted">涉及 {{ health.summary.totalFiles }} 个文件</div>
          </SCard>
          <SCard :scrollable="false">
            <div class="muted">影子工作区</div>
            <div class="metric-value mono">{{ health.projectHash }}</div>
            <div class="muted">关窗自动最小化到托盘</div>
          </SCard>
        </div>

        <SCard :scrollable="false" :header-props="{ class: 'panel-heading' }">
          <template #header>
            <div>
              <h2 class="panel-title">诊断结果</h2>
              <div class="muted">与 MCP 及 Rust shadow-check 喂给 AI 的内容完全一致</div>
            </div>

          </template>
          <pre class="code-block">{{ diagnosticNotice || diagResult?.compactText }}</pre>
        </SCard>
      </section>

      <section v-else-if="activeTab === 'shadow-engine'" class="page-content">
        <SCard title="运行操作" title-as="h2" :description="devStatus ? '开发服务 · ' + devStatus : undefined">
          <template #extra>
            <STag :color="health ? 'success' : 'accent'" size="sm" variant="soft">{{ health ? '守护进程已连接' : '守护进程未连接' }}</STag>
          </template>
          <div class="inline-group">
            <SButton color="primary" size="sm" :disabled="!health || engineBusy" @click="runEngine('run_shadow_build')">运行构建</SButton>
            <SButton variant="outline" size="sm" :disabled="!health || engineBusy" @click="runEngine('start_shadow_dev')">启动开发服务</SButton>
            <SButton variant="ghost" size="sm" :disabled="!health || engineBusy" @click="requestConfirm({ title: '停止开发服务？', message: '该项目的开发服务器及子进程将结束。', confirmLabel: '停止', onConfirm: () => runEngine('stop_shadow_dev') })">停止开发服务</SButton>
          </div>
        </SCard>
        <SCard title="执行输出" title-as="h2">
          <template #extra>
            <SButton variant="outline" size="sm" :disabled="!health || engineBusy" @click="runEngine('get_runtime_logs')">查看日志</SButton>
          </template>
          <p v-if="engineBusy" class="muted" role="status">正在执行…</p>
          <pre v-if="engineOutput" class="code-block engine-output">{{ engineOutput }}</pre>
          <SEmpty v-else-if="!engineBusy" size="sm"
            :description="health ? '构建结果和开发服务日志会显示在这里。' : '连接当前仓库的守护进程后即可运行操作。'" />
        </SCard>
      </section>

      <section v-else-if="activeTab === 'workspaces'" class="page-content">
        <div class="split-workbench">
          <SCard :scrollable="false" :header-props="{ class: 'panel-heading' }">
            <template #header>
              <h2 class="panel-title">工作区列表<span v-if="registryReady"> ({{ workspaces.length }})</span></h2>
              <SButton color="primary" size="sm" :disabled="!registryReady" @click="handlePickWorkspaceDir">+ 新建工作区</SButton>
            </template>
            <SEmpty
              v-if="registryReady && workspaces.length === 0"
              size="sm"
              description="尚未添加本地工作区，点击右上角「+ 新建工作区」接入你的第一个真实项目"
            />
            <SList v-else-if="workspaces.length" size="sm" class="record-list workspace-list">
              <SListItem v-for="ws in workspaces" :key="ws.path" class="workspace-row"
                :data-selected="selectedWorkspace?.path === ws.path">
                <div class="workspace-row-title">
                  <SButton
                    size="sm"
                    class="workspace-name"
                    variant="ghost"
                    :aria-pressed="selectedWorkspace?.path === ws.path"
                    @click="selectedWorkspacePath = ws.path"
                  >{{ ws.name }}</SButton>
                  <STag v-if="isWorkspaceActive(ws)" color="primary" variant="soft" size="sm">当前使用</STag>
                </div>
                <div class="workspace-row-details">
                  <div class="muted mono">{{ ws.path }}</div>
                  <small class="muted">{{ workspaceFolders(ws).length }} 个文件夹 · {{ ws.sources.length }} 个链接</small>
                </div>
                <div class="workspace-row-actions inline-group">
                  <SButton v-if="!isWorkspaceActive(ws)" variant="outline" size="sm" @click="activateWorkspace(ws)">设为当前</SButton>
                  <SButton variant="ghost" size="sm" @click="handleDeleteWorkspace(ws)">移除</SButton>
                </div>
              </SListItem>
            </SList>
          </SCard>

          <div v-if="selectedWorkspace" class="section-stack">
            <SCard :scrollable="false" :header-props="{ class: 'panel-heading' }">
              <template #header>
                <div>
                  <h2 class="panel-title">项目设置 · {{ selectedWorkspace.name }}</h2>
                  <div class="muted">支持同一工作区绑定多个本地代码文件夹，并指定其中一个为「主要」目录</div>
                </div>
              </template>

              <div class="inline-group section-tools">
                <span class="muted">项目名称</span>
                <SInput
                  v-model="workspaceNameDraft"
                  size="sm"
                  class="grow-field"
                  placeholder="输入工作区项目名称（如：众讯OA）"
                  @keyup.enter="handleSaveWorkspaceName"
                  @blur="handleSaveWorkspaceName"
                />
                <SButton variant="pure" size="sm" @click="handleSaveWorkspaceName">保存名称</SButton>
              </div>

              <div class="panel-heading section-tools">
                <h2 class="panel-title">源文件夹 ({{ workspaceFolders(selectedWorkspace).length }})</h2>
                <SButton color="primary" size="sm" @click="handleAddWorkspaceFolder">+ 添加文件夹</SButton>
              </div>

              <div class="section-stack">
                <SList size="sm" class="record-list">
                  <SListItem
                    v-for="folder in workspaceFolders(selectedWorkspace)"
                    :key="folder"
                  >
                    <div class="record-row">
                      <div class="grow-field">
                        <div class="inline-group">
                          <strong>{{ folderBasename(folder) }}</strong>
                          <STag v-if="folder === selectedWorkspace.path" color="primary" variant="soft" size="sm">主要</STag>
                          <STag v-if="projectRoot.trim() === folder" color="accent" variant="soft" size="sm">当前连接</STag>
                          <STag :color="folderHealthMap[folder] ? 'primary' : 'accent'" variant="soft" size="sm">
                            {{ folderHealthMap[folder] ? `守护中 · PID ${folderHealthMap[folder]!.pid}` : '未启动' }}
                          </STag>
                        </div>
                        <div class="muted mono">{{ folder }}</div>
                      </div>
                      <div class="inline-group">
                        <SButton
                          v-if="folder !== selectedWorkspace.path"
                          variant="pure"
                          size="sm"
                          @click="handleSetPrimaryFolder(folder)"
                        >
                          设为主要
                        </SButton>
                        <SButton
                          v-if="workspaceFolders(selectedWorkspace).length > 1"
                          variant="pure"
                          size="sm"
                          @click="handleRemoveWorkspaceFolder(folder)"
                        >
                          移除
                        </SButton>
                      </div>
                    </div>
                  </SListItem>
                </SList>
              </div>
            </SCard>
          </div>

          <SCard :scrollable="false" :header-props="{ class: 'panel-heading' }" v-else>
            <template #header>
              <h2 class="panel-title">还没有选中的工作区</h2>
            </template>
            <SEmpty
              size="sm"
              description="请先点击左侧「+ 新建工作区」添加本地项目目录；支持为同一工作区绑定多个仓库目录，零污染宿主仓库。"
            />
          </SCard>
        </div>
      </section>

      <section v-else-if="activeTab === 'todos'" class="page-content">
        <SCard :scrollable="false" :header-props="{ class: 'panel-heading' }">
          <template #header>
            <div class="inline-group">
              <SButton color="primary" size="sm" @click="openCreateTodoModal">+ 新增待办</SButton>
              <SButton v-if="hasTodoDraft" color="primary" variant="soft" size="sm" @click="openCreateTodoModal">继续草稿</SButton>
              <SSegment v-model="todoFilter" size="sm" :list-props="{ 'aria-label': '筛选待办状态' }"
                :items="[{ value: 'all', label: '全部' }, { value: 'pending', label: '待处理' }, { value: 'in-progress', label: '进行中' }, { value: 'done', label: '已完成' }]" />
            </div>
            <div class="inline-group">
              <SInput v-model="todoSearch" size="sm" class="search-field" placeholder="搜索待办..." clearable />
              <SSegment v-model="todoView" size="sm" :list-props="{ 'aria-label': '待办视图' }"
                :items="[{ value: 'grid', label: '网格' }, { value: 'table', label: '表格' }]" />
            </div>
          </template>

          <p v-if="todoReadError" role="alert">{{ todoReadError }}</p>
          <WorkspaceTodoList v-else :todos="filteredTodos" :mode="todoView" :is-filtered="todoFilter !== 'all' || Boolean(todoSearch.trim())"
            @toggle="handleToggleTodoStatus" @edit="openEditTodoModal" @remove="handleDeleteTodo" @preview="lightboxSrc = $event" />
        </SCard>

        <TodoComposerModal
          :open="todoModalOpen"
          :editing-todo="editingTodo"
          :draft-key="todoDraftKey"
          @close="todoModalOpen = false"
          :save-error="todoError"
          :save="handleTodoModalSubmit"
          @draft-change="(v) => (hasTodoDraft = v)"
          @preview-image="(src) => (lightboxSrc = src)"
          @request-confirm="requestConfirm"
        />

        <SDialog
          :open="Boolean(lightboxSrc)"
          title="预览截图"
          class="image-popup"
          @update:open="(open) => { if (!open) lightboxSrc = null }"
        >
          <img v-if="lightboxSrc" :src="lightboxSrc" class="preview-image" alt="待办附件截图" />
        </SDialog>
      </section>

      <section v-else-if="activeTab === 'plugins-hub'" class="page-content">
        <FeishuConnection :session="feishuSession" :progress="feishuProgress" :action="feishuAction"
          :error="feishuError || feishuSession.error || ''" @bind="handleStartFeishuQr" @logout="handleLogoutFeishu"
          @install="handleInstallFeishuCli" @uninstall="handleUninstallFeishuCli" @check="runFeishuAction('check')"
          @open="url => openWorkspaceSourceLink(url).catch(err => showToast(String(err)))"
          @copy="url => copyText('feishu-grant', url, '授权链接')" />
        <FeishuRecordsDialog v-if="recordEditor" :key="recordEditor.root + recordEditor.source.url"
          :source="recordEditor.source" :project-root="recordEditor.root" @close="recordEditor = null"
          @request-confirm="requestConfirm" @archived="refreshPluginsAndTasks" />

        <SCard :scrollable="false" :header-props="{ class: 'panel-heading' }">
          <template #header>
            <div class="inline-group">
              <div>
                <h2 class="panel-title">工作区可用来源 ({{ selectedWorkspace?.sources.length ?? 0 }})</h2>
                <div v-if="selectedWorkspace" class="muted mono">{{ selectedWorkspace.path }}</div>
              </div>
              <SSelect
                v-if="workspaces.length > 0"
                v-model="selectedWorkspacePath"
                :items="pluginWorkspaceSelectItems"
                size="sm"
                class="search-field"
                @update:model-value="refreshPluginsAndTasks"
              />
            </div>
            <SButton
              v-if="selectedWorkspace"
              color="primary"
              size="sm"
              @click="openNewSourceForm"
            >+ 添加链接</SButton>
          </template>

          <SEmpty
            v-if="registryReady && !selectedWorkspace"
            size="sm"
            description="请先在「工作区 → 工作区配置」添加本地工作区，再配置来源链接。"
          />
            <div v-else-if="selectedWorkspace" class="section-stack">
            <div class="inline-group">
              <SButton :color="sourceKindFilter === 'all' ? 'primary' : 'accent'" :variant="sourceKindFilter === 'all' ? 'solid' : 'outline'" size="sm" @click="sourceKindFilter = 'all'">全部 ({{ selectedWorkspace.sources.length }})</SButton>
              <SButton v-for="option in sourceKindOptions" :key="option.value"
                :color="sourceKindFilter === option.value ? 'primary' : 'accent'"
                :variant="sourceKindFilter === option.value ? 'solid' : 'outline'" size="sm"
                @click="sourceKindFilter = option.value">{{ option.label }}</SButton>
            </div>

            <SEmpty v-if="filteredWorkspaceSources.length === 0" size="sm" description="该工作区下暂无对应链接，点右上角「+ 添加链接」录入" />
            <STable v-else :data="filteredWorkspaceSources" :columns="sourceColumns" :row-key="(row) => row.alias"
              size="sm" bordered rounded :content-props="{ 'aria-label': '工作区可用来源' }" :ui="{ content: 'source-table' }">
              <template #label="{ row: src }">
                <strong class="source-ellipsis" :title="src.label">{{ src.label }}</strong>
              </template>
              <template #kind="{ row: src }">
                <STag color="primary" variant="soft" size="sm">{{ sourceKindLabel(src.kind) }}</STag>
              </template>
              <template #releaseVersion="{ row: src }">
                <span class="source-ellipsis" :title="src.releaseVersion">{{ src.releaseVersion }}</span>
              </template>
              <template #alias="{ row: src }">
                <code class="muted source-ellipsis" :title="src.alias">{{ src.alias }}</code>
              </template>
              <template #url="{ row: src }">
                <div class="source-actions">
                  <SButton v-if="src.kind === 'api-doc' || src.kind === 'scenario'" size="sm" variant="outline"
                    @click="documentInspector = src">试读 / 登录</SButton>
                  <SButton v-if="src.kind === 'feishu-table'" color="primary" variant="soft" size="sm"
                    :aria-busy="pullingFeishuSource === src.alias"
                    :disabled="Boolean(pullingFeishuSource)" @click="handlePullFeishuSource(src)">
                    {{ pullingFeishuSource === src.alias ? '拉取中…' : '拉取表格' }}
                  </SButton>
                  <SButton v-if="src.kind === 'feishu-table' && selectedWorkspace" variant="outline" size="sm"
                    @click="recordEditor = { source: src, root: selectedWorkspace.path }">管理记录</SButton>
                  <SButtonIcon class="source-open-link" :icon="externalLinkIcon" variant="outline" size="sm"
                    :aria-label="`打开来源「${src.label}」`" title="在浏览器中打开" @click="handleOpenSource(src)" />
                  <SButton variant="pure" size="sm" @click="openEditSourceForm(src)">编辑</SButton>
                  <SButton variant="pure" size="sm" @click="handleDeleteSource(src.alias)">删除</SButton>
                </div>
              </template>
            </STable>
          </div>
        </SCard>

        <DocumentSourceDialog v-if="documentInspector && selectedWorkspace" :key="selectedWorkspace.path + documentInspector.alias"
          :project-root="selectedWorkspace.path" :source="documentInspector" @close="documentInspector = null"
          @request-confirm="requestConfirm" />

        <SDialog :open="sourceFormOpen" class="source-popup" :ui="{ content: 'field-focus-gutter' }"
          :title="editingSourceAlias === null ? '添加来源链接' : '编辑来源链接'"
          :description="selectedWorkspace ? '工作区：' + selectedWorkspace.name : undefined"
          @update:open="open => { if (!open) closeSourceForm() }">
          <form id="workspace-source-form" class="section-stack" :aria-busy="sourceSaving" @submit.prevent="handleSaveSource">
            <SAlert v-if="sourceSaveError" color="destructive" variant="soft" :description="sourceSaveError" role="alert" />
            <div class="inline-group">
              <SLabel for="source-kind">来源类型</SLabel>
              <STag v-if="editingSourceAlias" size="sm">{{ sourceKindLabel(sourceDraft.kind) }}</STag>
              <SSelect v-else id="source-kind" v-model="sourceDraft.kind" :items="sourceKindOptions" :disabled="sourceSaving"
                @update:model-value="kind => sourceDraft.pluginId = defaultPluginForKind(kind as WorkspaceSourceKind)" />
            </div>
            <div class="source-form-field">
              <SLabel for="source-label">链接名称</SLabel>
              <SInput id="source-label" v-model="sourceDraft.label" :disabled="sourceSaving" />
            </div>
            <div class="source-form-field">
              <SLabel for="source-url">来源链接</SLabel>
              <SInput id="source-url" v-model="sourceDraft.url" :disabled="sourceSaving"
                :placeholder="sourceDraft.kind === 'feishu-table' ? '粘贴飞书表格的完整链接' : '粘贴完整链接'" />
            </div>
            <div v-if="sourceDraft.kind === 'scenario' || sourceDraft.kind === 'api-doc'" class="source-form-field">
              <SLabel for="source-purpose">什么时候用它</SLabel>
              <SInput id="source-purpose" v-model="sourceDraft.purpose" :disabled="sourceSaving" placeholder="例如：查询退款接口、参数和返回值" />
            </div>
            <div class="source-form-meta">
              <div class="source-form-field">
                <SLabel for="source-version">业务版本（选填）</SLabel>
                <SInput id="source-version" v-model="sourceDraft.releaseVersion" :disabled="sourceSaving" />
              </div>
              <div class="source-form-field">
                <SLabel for="source-alias">短别名（选填）</SLabel>
                <SInput id="source-alias" v-model="sourceDraft.alias" :disabled="sourceSaving" />
              </div>
            </div>
          </form>
          <template #footer>
            <SButton variant="ghost" size="sm" :disabled="sourceSaving" @click="closeSourceForm">取消</SButton>
            <SButton color="primary" size="sm" type="submit" form="workspace-source-form" :disabled="sourceSaving">
              {{ sourceSaving ? '保存中…' : '保存链接' }}
            </SButton>
          </template>
        </SDialog>

        <SCard :scrollable="false" :header-props="{ class: 'panel-heading' }">
          <template #header>
            <div>
              <h2 class="panel-title">已发现插件 ({{ externalPlugins.length }})</h2>
              <div class="muted">内置飞书表格模块随安装包自动加载，更多插件可放入 ~/.config/quiteer-loom/plugins/</div>
            </div>
            <SButton variant="pure" size="sm" @click="refreshPluginsAndTasks">刷新插件与任务包</SButton>
          </template>
          <SEmpty v-if="externalPlugins.length === 0" size="sm" description="暂未发现外部插件，点击右上角刷新或完成上方飞书扫码授权后拉取任务" />
          <SList size="sm" class="record-list">
            <SListItem v-for="plg in externalPlugins" :key="plg.id">
              <div class="record-row">
                <div class="grow-field">
                  <div class="inline-group">
                    <strong>{{ plg.name }}</strong>
                    <code>{{ plg.id }}</code>
                    <STag color="primary" variant="soft" size="sm">v{{ plg.version }}</STag>
                  </div>
                  <div class="todo-rich-body">{{ plg.description }}</div>
                </div>
              </div>
            </SListItem>
          </SList>
        </SCard>

        <div class="split-workbench">
          <SCard :scrollable="false" :header-props="{ class: 'panel-heading' }">
            <template #header>
              <h2 class="panel-title">任务包列表 ({{ taskList.length }})</h2>
            </template>
            <SEmpty v-if="taskList.length === 0" size="sm" description="当前工作区暂无已拉取的任务包" />
            <SList v-else size="sm" class="record-list">
              <SListItem v-for="item in taskList" :key="item.taskId">
                <div class="record-row">
                  <SButton
                    size="sm"
                    :color="selectedTask?.taskId === item.taskId ? 'primary' : 'accent'"
                    :variant="selectedTask?.taskId === item.taskId ? 'soft' : 'pure'"
                    :aria-pressed="selectedTask?.taskId === item.taskId"
                    @click="selectTaskItem(item.taskId)"
                  >{{ item.title || item.taskId }}</SButton>
                  <STag color="primary" variant="soft" size="sm">{{ item.kind }}</STag>
                </div>
                <span class="muted mono">{{ item.taskId }} · {{ item.sourcePlugin }} · ~{{ item.estimatedTokens }}t</span>
              </SListItem>
            </SList>
          </SCard>

          <SCard :scrollable="false">
            <SEmpty v-if="!selectedTask" size="sm" description="选择左侧任务包查看清洗后的条目详情与分块派发指令" />
            <template v-else>
              <div class="panel-heading">
                <div>
                  <h2 class="panel-title">{{ selectedTask.title || selectedTask.taskId }} (v{{ selectedTask.version }})</h2>
                  <div class="muted">共 {{ parsedTaskRows.length }} 条 · 累计占用 {{ formatBytes(selectedTask.totalSizeBytes) }}</div>
                </div>
                <div class="inline-group">
                  <SSelect v-if="selectedTask.versions.length > 1" size="sm" aria-label="查看历史版本"
                    :model-value="String(selectedTask.version)"
                    :items="selectedTask.versions.map(v => ({ value: String(v.version), label: `r${v.version} · ${v.releaseVersion ?? '未标注'}${v.pinned ? ' · 已固定' : ''}` }))"
                    @update:model-value="v => selectedTask && selectTaskItem(selectedTask.taskId, Number(v))" />
                  <SButton variant="pure" size="sm" @click="autoChunkRows">智能勾选 3 条</SButton>
                  <SButton color="primary" size="sm" :disabled="selectedChunkIds.length === 0" @click="copyBatchDispatch">
                    复制派发指令 ({{ selectedChunkIds.length }})
                  </SButton>
                  <SButton variant="pure" size="sm" @click="handleVersionAction(selectedTask.versions.find((v) => v.version === selectedTask?.version)?.pinned ? 'unpin' : 'pin')">
                    {{ selectedTask.versions.find((v) => v.version === selectedTask?.version)?.pinned ? '取消固定' : '固定版本' }}
                  </SButton>
                  <SButton variant="pure" size="sm" @click="requestPruneTaskVersions">清理旧版</SButton>
                </div>
              </div>
              <div class="record-row section-tools">
                <SSegment v-model="taskViewMode" size="sm" :list-props="{ 'aria-label': '任务包视图' }"
                  :items="[{ value: 'grid', label: '卡片' }, { value: 'list', label: '列表' }, { value: 'raw', label: '纯文本' }]" />
                <SInput v-model="taskSearch" size="sm" class="search-field" placeholder="筛选任务条目..." clearable />
              </div>
              <SAlert v-if="selectedTask.tableSummary" title="本版摘要" color="primary" variant="soft">
                <div style="white-space: pre-line">{{ selectedTask.tableSummary }}</div>
              </SAlert>
              <SButton v-if="selectedTask.sourcePlugin === 'quiteer-plugin-feishu-tables'" variant="outline" size="sm"
                @click="copyTableSummaryPrompt">复制给 AI 总结最新数据的指令</SButton>
              <pre v-if="taskViewMode === 'raw'" class="code-block">{{ selectedTask.compactText }}</pre>
              <SList v-else size="sm" class="record-list" :class="{ 'tiles-grid': taskViewMode === 'grid' }">
                <SListItem v-for="row in parsedTaskRows" :key="row.id">
                  <SCheckbox
                    :model-value="selectedChunkIds.includes(row.id)"
                    :label="row.id + ' ' + row.title"
                    color="primary"
                    size="sm"
                    @update:model-value="toggleChunkRow(row.id)"
                  />
                </SListItem>
              </SList>
            </template>
          </SCard>
        </div>
      </section>

      <section v-else-if="activeTab === 'port-radar'" class="page-content">
        <SCard :scrollable="false" :header-props="{ class: 'panel-heading' }">
          <template #header>
            <div>
              <h2 class="panel-title">监听端口 ({{ filteredPorts.length }} / {{ ports.length }})</h2>
              <div class="muted">自动识别进程名与用途，默认隐藏 Windows 系统端口，避免误杀关键系统服务。</div>
            </div>
            <SButton color="primary" size="sm" @click="refreshPorts">重新扫描端口</SButton>
          </template>
          <div class="record-row section-tools">
            <SSegment
              :model-value="portFilterMode"
              :items="[{ value: 'dev', label: '仅开发进程' }, { value: 'all', label: `全部 (${ports.length})` }]"
              size="sm"
              @update:model-value="(val) => (portFilterMode = val as 'dev' | 'all')"
            />
            <SInput
              v-model="portSearch"
              size="sm"
              class="search-field"
              placeholder="筛选端口号 / 进程名 / 用途..."
              clearable
            />
          </div>
          <SEmpty
            v-if="filteredPorts.length === 0"
            size="sm"
            :description="ports.length === 0 ? '暂无检测到监听端口，点击右上角「重新扫描端口」刷新' : '当前筛选下无匹配端口，可切换上方筛选条件或「全部」查看'"
          />
          <STable v-else
            :data="filteredPorts"
            :columns="portColumns"
            :row-key="(row) => row.pid + '-' + row.port + '-' + row.address"
            :content-props="{ 'aria-label': '端口与进程雷达' }"
            :ui="{ scroll: 'table-scroll' }"
            size="sm"
            bordered
            rounded
          >
            <template #port="{ row: p }">
              <span class="mono"><strong>:{{ p.port }}</strong></span>
            </template>
            <template #command="{ row: p }">
              <span class="mono">{{ p.command }}</span>
            </template>
            <template #meta="{ row: p }">
              <div class="inline-group">
                  <STag :color="p.meta.kind === 'dev' ? 'primary' : 'accent'" variant="soft" size="sm">{{ p.meta.label }}</STag>
                  <span v-if="p.meta.hint" class="muted">{{ p.meta.hint }}</span>
                </div>
            </template>
            <template #pid="{ row: p }">
              <span class="mono muted">{{ p.pid }}</span>
            </template>
            <template #address="{ row: p }">
              <span class="mono muted">{{ p.address }}</span>
            </template>
            <template #canTerminate="{ row: p }">
              <STag v-if="!p.canTerminate" color="accent" variant="soft" size="sm" title="系统核心进程受保护，不建议终止">系统保护</STag>
                <SButton
                  v-else
                  variant="pure"
                  size="sm"
                  @click="requestConfirm({ title: `终止进程 ${p.command} (PID ${p.pid})？`, message: `将释放端口 :${p.port} 并结束对应进程。`, confirmLabel: '确认终止', danger: true, onConfirm: () => handleKillPid(p.pid) })"
                >
                  释放端口
                </SButton>
            </template>
          </STable>
        </SCard>
      </section>

      <section v-else-if="activeTab === 'skills-hub'" class="page-content">
        <SCard :scrollable="false" :header-props="{ class: 'panel-heading' }">
          <template #header>
            <div>
              <h2 class="panel-title">安装范围与用量</h2>
              <div class="muted">
                常驻上下文估算：<strong>{{ skillBudget.alwaysOn }} Tokens</strong>（建议 ≤ 900） · 峰值触发：{{ skillBudget.peakTrigger }} Tokens
              </div>
            </div>
            <div class="inline-group">
              <SSegment :model-value="skillGlobalScope ? 'global' : 'project'" size="sm"
                :items="[{ value: 'global', label: '全局安装' }, { value: 'project', label: '项目影子目录' }]"
                :list-props="{ 'aria-label': '安装范围' }" @update:model-value="value => skillGlobalScope = value === 'global'" />
              <SButton variant="pure" size="sm" @click="refreshInstalledSkills">刷新已装</SButton>
            </div>
          </template>
        </SCard>

        <div class="tiles-grid">
          <SCard v-for="skill in CURATED_SKILLS" :key="skill.id" :scrollable="false"
            :header-props="{ class: 'skill-card-heading' }">
            <template #header>
              <div>
                <h2 class="panel-title">{{ skill.name }}</h2>
                <div class="muted mono" :title="skill.source">{{ skill.source }}</div>
              </div>
              <SButton
                v-if="findInstalledSkill(skill.id, skill.skillFlag)"
                color="destructive"
                variant="outline"
                size="xs"
                shape="square"
                title="卸载此 Skill"
                aria-label="卸载此 Skill"
                @click="handleUninstallSkill(skill, findInstalledSkill(skill.id, skill.skillFlag)!.name)"
              >
                <SIcon icon="lucide:trash-2" />
              </SButton>
              <SButton
                v-else
                color="info"
                variant="outline"
                size="xs"
                shape="square"
                :disabled="isInstallingSkill(skill.id)"
                :title="isInstallingSkill(skill.id) ? '安装中...' : '安装此 Skill'"
                aria-label="安装此 Skill"
                @click="handleInstallSkill(skill)"
              >
                <SIcon v-if="!isInstallingSkill(skill.id)" icon="lucide:download" />
                <span v-else>…</span>
              </SButton>
            </template>
            <p class="summary">{{ skill.description }}</p>
            <div class="inline-group muted">
              <span>{{ skill.author }} · 占用 {{ skill.tokenFootprint }}</span>
              <STag :color="findInstalledSkill(skill.id, skill.skillFlag) ? 'primary' : 'accent'" variant="soft" size="sm">
                {{ findInstalledSkill(skill.id, skill.skillFlag) ? '已安装' : skill.trustBadge }}
              </STag>
            </div>
          </SCard>
        </div>

        <SCard :scrollable="false" :header-props="{ class: 'panel-heading' }">
          <template #header>
            <h2 class="panel-title">本机已安装 Skills ({{ installedSkills.length }})</h2>
          </template>
          <SEmpty v-if="installedSkills.length === 0" size="sm" description="暂未检测到已安装的 Skills，可从上方白名单一键安装" />
          <SList size="sm" class="record-list">
            <SListItem v-for="s in installedSkills" :key="s.name">
              <div class="record-row">
                <div class="grow-field">
                  <div class="inline-group">
                    <strong>{{ s.name }}</strong>
                    <STag color="primary" variant="soft" size="sm">常驻 ~{{ s.alwaysOnTokens }}t</STag>
                    <STag color="accent" variant="soft" size="sm">触发 ~{{ s.triggerTokens }}t</STag>
                  </div>
                </div>
              </div>
            </SListItem>
          </SList>
        </SCard>
      </section>

      <section v-else-if="activeTab === 'git-safety'" class="page-content">
        <SCard :scrollable="false" :header-props="{ class: 'panel-heading' }">
          <template #header>
            <div>
              <h2 class="panel-title">创建安全快照</h2>
              <div class="muted">在 AI 批量改代码前一键存盘，不产生多余 commit、不污染 git status 与分支历史。</div>
            </div>
            <SButton variant="pure" size="sm" @click="refreshGitSafety">刷新快照与 Worktree</SButton>
          </template>
          <div class="inline-group">
            <SInput v-model="snapshotLabel" size="sm" class="search-field" placeholder="快照标签（如 before-refactor）" clearable />
            <SButton color="primary" size="sm" :disabled="!projectRoot.trim()" @click="handleCreateSnapshot">
              立即打安全快照
            </SButton>
          </div>
        </SCard>

        <STabs default-value="snapshots" :list-props="{ 'aria-label': 'Git 安全记录' }"
          :items="[{ value: 'snapshots', label: `历史安全快照 (${snapshots.length})` }, { value: 'worktrees', label: `Git 工作树 (${worktrees.length})` }]">
          <template #content="{ value }">
            <SCard v-if="value === 'snapshots'" :scrollable="false">
              <SEmpty v-if="!snapshots.length" size="sm"
                :description="projectRoot.trim() ? '当前仓库暂无安全快照，可在上方创建。' : '请先选择本地 Git 仓库。'" />
              <SList v-else class="record-list">
                <SListItem v-for="snap in snapshots" :key="snap.refName" class="git-list-item">
                  <div class="git-history-entry">
                    <div>
                      <div class="inline-group">
                        <strong>{{ snap.label }}</strong>
                        <STag variant="soft" size="sm" class="mono">{{ snap.sha.slice(0, 8) }}</STag>
                      </div>
                      <div class="supporting mono">{{ snap.refName }}</div>
                    </div>
                    <SButton variant="outline" size="sm"
                      @click="copyText('snap-' + snap.sha, `git checkout ${snap.sha} -- .`, '回滚命令')">
                      {{ copiedKey === 'snap-' + snap.sha ? '已复制' : '复制回滚命令' }}
                    </SButton>
                  </div>
                </SListItem>
              </SList>
            </SCard>
            <SCard v-else :scrollable="false">
              <SEmpty v-if="!worktrees.length" size="sm"
                :description="projectRoot.trim() ? '当前目录暂无可显示的 Git 工作树。' : '请先选择本地 Git 仓库。'" />
              <SList v-else class="record-list">
                <SListItem v-for="wt in worktrees" :key="wt.path" class="git-list-item">
                  <div class="git-history-entry">
                    <div class="mono">{{ wt.path }}</div>
                    <STag :color="wt.branch ? 'primary' : 'accent'" variant="soft" size="sm">{{ wt.branch || '分离 HEAD' }}</STag>
                  </div>
                </SListItem>
              </SList>
            </SCard>
          </template>
        </STabs>
      </section>

      <section v-else-if="activeTab === 'setup'" class="page-content">
        <SCard v-if="isTauriRuntime()" :scrollable="false">
          <div class="panel-heading">
            <SLabel for="auto-harness">启动时自动接入 Harness</SLabel>
            <SSwitch :model-value="autoHarness.report.value?.enabled ?? false" :disabled="autoHarness.busy.value"
              :control-props="{ id: 'auto-harness', 'aria-label': '启动时自动接入 Harness' }"
              @update:model-value="value => autoHarness.run(value ? 'on' : 'off')" />
          </div>
          <p class="muted" role="status" style="white-space: pre-line">{{ autoHarness.details.value }}</p>
          <SButton size="sm" variant="pure" :disabled="autoHarness.busy.value" @click="autoHarness.run('sync')">重新检测</SButton>
        </SCard>
        <SSegment v-model="activeAgent" size="md" :list-props="{ 'aria-label': '选择 AI 工具' }"
          :items="agentGuides.map(guide => ({ value: guide.id, label: guide.name + (installedAgents[guide.id] ? ' · 已安装' : '') }))" />

        <SCard :scrollable="false" :header-props="{ class: 'panel-heading' }">
          <template #header>
            <div>
              <h2 class="panel-title">集成能力</h2>
              <div class="muted">关闭任意项后，当前工具会按所选能力生成配置。</div>
            </div>
            <div class="inline-group">
              <STag color="primary" variant="soft" size="sm">{{ enabledIntegrationCount }} / {{ visibleIntegrationSwitches.length }} 已开启</STag>
              <SButton variant="pure" size="sm" @click="enableAllIntegrations">全部开启</SButton>
            </div>
          </template>
          <SList class="record-list">
            <SListItem v-for="item in visibleIntegrationSwitches" :key="item.key">
              <div class="switch-info">
                <div class="inline-group">
                  <strong>{{ item.label }}</strong>
                  <STag :color="integrationToggles[item.key] ? 'primary' : 'accent'" variant="soft" size="sm">{{ item.tag }}</STag>
                  <STag
                    v-if="!['includeChromeDevTools', 'includeModernWebGuidance', 'includeWindowsMcp', 'includeMacPeekaboo'].includes(item.key)"
                    color="success"
                    variant="soft"
                    size="sm"
                  >随包内置</STag>
                  <STag
                    v-else-if="item.key === 'includeWindowsMcp'"
                    :color="runtimePrereqs.uvx ? 'primary' : 'accent'"
                    variant="soft"
                    size="sm"
                  >{{ runtimePrereqs.uvx ? 'uvx 就绪' : '缺 uvx (需装 uv)' }}</STag>
                  <STag
                    v-else
                    :color="runtimePrereqs.npx ? 'primary' : 'accent'"
                    variant="soft"
                    size="sm"
                  >{{ runtimePrereqs.npx ? 'npx 就绪' : '缺 npx' }}</STag>
                </div>
                <div class="muted">{{ item.desc }}</div>
              </div>
              <template #trailing>
                <SSwitch
                  :model-value="integrationToggles[item.key]" :control-props="{ 'aria-label': item.label }"
                  size="sm" @update:model-value="toggleIntegration(item.key)"
                />
              </template>
            </SListItem>
          </SList>
        </SCard>

        <SAlert
          color="primary"
          variant="soft"

          :title="currentAgentGuide.tipTitle"
          :description="currentAgentGuide.tipBody"
        />

        <SCard v-if="activeAgent === 'deepseek'" :scrollable="false">
          <div class="section-stack">
            <span class="muted">{{ projectRoot.trim() || '请先选择项目目录' }}</span>
            <div class="inline-group">
              <SButton color="primary" size="sm" :disabled="!projectRoot.trim() || dshBusy" @click="generateDshSetup">
                {{ dshBusy ? '正在生成…' : '生成 DSH 启动配置' }}
              </SButton>
              <SButton v-if="dshCommand" size="sm" variant="outline" @click="copyText('dsh-launch', dshCommand, '启动命令')">复制启动命令</SButton>
            </div>
            <SAlert v-if="dshError" color="destructive" :description="dshError" role="alert" />
            <code v-if="dshCommand" class="mono" style="overflow-wrap: anywhere" role="status">{{ dshCommand }}</code>
          </div>
        </SCard>

        <SCard :scrollable="false" :header-props="{ class: 'panel-heading' }" v-for="block in currentAgentGuide.blocks" :key="block.key">
          <template #header>
            <div>
              <div class="panel-title">{{ block.title }}</div>
              <div class="muted">{{ block.description }}</div>
            </div>
            <div class="inline-group">
              <SButton
                variant="pure"
                size="sm"
                class="mono"
                title="点击复制目标文件路径"
                @click="copyText(block.key + '-path', block.targetPath, block.targetPath)"
              >
                {{ block.targetPath }}
              </SButton>
              <SButton
                v-if="block.format !== 'CLI'"
                color="primary"
                size="sm"
                title="写入目标配置文件，写入前先备份旧文件"
                @click="handleWriteConfig(block.targetPath, block.content)"
              >
                一键写入
              </SButton>
            </div>
          </template>
          <div class="config-preview">
            <div class="config-preview-toolbar">
              <STag color="accent" variant="soft" size="sm">{{ block.format }}</STag>
              <SClipboard :value="block.content" :copy-icon="copyConfigIcon" :copied-icon="copiedConfigIcon"
                type="button" only-icon color="accent" variant="soft" size="sm" title="复制配置"
                :aria-label="'复制 ' + block.title"
                @copied="showToast(`已复制：${currentAgentGuide.name} ${block.format} 配置`)"
                @copy-error="showToast('复制失败，请手动选中复制')" />
            </div>
            <SScrollArea type="auto" size="sm" :ui="{ viewport: 'config-preview-viewport', thumb: 'config-preview-thumb' }"
              :viewport-props="{ tabindex: 0, role: 'region', 'aria-label': block.title + ' · ' + block.format }">
              <pre><code>{{ block.content }}</code></pre>
            </SScrollArea>
          </div>
        </SCard>
      </section>

      <section v-else class="page-content">
        <SCard :scrollable="false" :header-props="{ class: 'panel-heading' }">
          <template #header>
            <span class="panel-title">{{ activeModule.name }}</span>
            <STag color="accent" variant="soft" size="sm">{{ activeModule.badge }}</STag>
          </template>
          <p class="summary">{{ activeModule.description }}</p>
        </SCard>
      </section>
  </SAppShell>

    <ConfirmActionDialog
      :request="pendingConfirmation"
      @cancel="dismissConfirmDialog"
      @confirm="acceptConfirmDialog"
    />
  </SConfigProvider>
</template>

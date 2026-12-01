<script setup lang="ts">
import type { AgentTaskPacket, DaemonHealthResult, GetDiagnosticsResult, QuiteerPluginManifest, TaskPacketListItem, TelemetrySnapshot } from '@shadow/protocol';
import { computed, defineAsyncComponent, onMounted, onUnmounted, ref, watch } from 'vue';
import {
  createSafetySnapshot,
  detectInstalledAgents,
  discoverExternalPlugins,
  manageTaskVersion,
  queryTaskPacketVersion,
  type VersionedTaskDetail,
  queryTasks,
  installCuratedSkill,
  isTauriRuntime,
  listInstalledSkills,
  killProcessByPid,
  listGitWorktrees,
  listSafetySnapshots,
  dockBackModuleWindow,
  listenTrayEvents,
  hideMainToTray,
  listenWindowDockBack,
  popoutModuleWindow,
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
  saveWorkspaceSource,
  removeWorkspaceSource,
  type WorkspaceSourceItem,
  type WorkspaceSourceKind,
  pickWorkspaceDirectory,
  validateWorkspaceDirectory,
  loadWorkspacesRegistry,
  saveWorkspacesRegistry,
  type RegisteredWorkspace,
  getFeishuSessionStatus,
  startRealFeishuQrLogin,
  logoutFeishu,
  type FeishuSessionState,
  queryFileLocks,
  unlockFileLock,
  queryBranchOverlaps,
  type FileLockEntry,
  type BranchOverlapEntry,
  type RuntimePrereqs,
  type StartupSelfCheckResult,
  type WorkspaceTodoItem,
  type TodoAttachmentUpload,
} from './composables/useShadowBridge';
import { buildAgentAdapterGuides, DEFAULT_AGENT_BUNDLE_OPTIONS, type AgentAdapterId } from './modules/agent-adapters';
import { runShadowEngine, type ShadowEngineAction } from './composables/useShadowBridge';
import { DESKTOP_MODULES } from './modules/registry';
import { CURATED_SKILLS, type CuratedSkillEntry } from './modules/skills-catalog';
import ModalLayer from './components/ModalLayer.vue';
const TodoComposerModal = defineAsyncComponent(() => import('./components/TodoComposerModal.vue'));

const urlParams = new URLSearchParams(window.location.search);
const popoutModuleId = ref<string | null>(urlParams.get('popout'));
const poppedModules = ref<string[]>([]);
// 主窗口默认展示清爽「总览首页 (overview)」，点击卡片进入详情页；独立窗口直接渲染对应详情页
const activeTab = ref<string>(popoutModuleId.value || 'overview');
const activeAgent = ref<AgentAdapterId>('claude-code');
const rawSavedProject = localStorage.getItem('quiteer_last_project') || '';
const sanitizedSavedProject = rawSavedProject === '/path/to/your-vue-desktop-app' ? '' : rawSavedProject;
if (rawSavedProject === '/path/to/your-vue-desktop-app') {
  localStorage.removeItem('quiteer_last_project');
}
const projectRoot = ref(urlParams.get('project') || sanitizedSavedProject);
const verifiedProjectRoot = ref('');
const notificationsEnabled = ref(localStorage.getItem('quiteer_notify') !== '0');

const health = ref<DaemonHealthResult | null>(null);
const diagResult = ref<GetDiagnosticsResult | null>(null);
const preflight = ref<PreflightReport | null>(null);
const telemetry = ref<TelemetrySnapshot | null>(null);
let pollTimer: number | null = null;
let lastErrorCount: number | null = null;
let lastLoopSignature = '';
const installedAgents = ref<Record<AgentAdapterId, boolean>>({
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
const installingSkillId = ref<string | null>(null);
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

const loading = ref(false);
const errorMsg = ref<string | null>(null);
const copiedKey = ref<string | null>(null);
const toastMessage = ref<string | null>(null);
let toastTimer: number | null = null;
let unlistenTray: (() => void) | null = null;
let unlistenDock: (() => void) | null = null;

const activeModule = computed(
  () => DESKTOP_MODULES.find((m) => m.id === activeTab.value) ?? DESKTOP_MODULES[0],
);
const navigation = [
  { title: '总览', tabs: [['overview', '总览'], ['cockpit', '托管驾驶舱']] },
  { title: '工作区', tabs: [['workspaces', '工作区配置'], ['todos', '待办'], ['git-safety', 'Git 安全']] },
  { title: '工具链', tabs: [['toolchain', '诊断与引擎'], ['port-radar', '端口与进程']] },
  { title: '接入', tabs: [['setup', 'AI 工具'], ['plugins-hub', '插件与任务包'], ['skills-hub', 'Skills']] },
];
const selectedGroup = computed(() => navigation.find(group => group.tabs.some(([id]) => id === activeTab.value)) ?? navigation[0]);
const engineOutput = ref('');
const engineBusy = ref(false);
const devStatus = ref('');
const devLogs = ref('');
const showDevLogs = ref(false);
let engineVersion = 0;

function displayDevState(result: Awaited<ReturnType<typeof runShadowEngine>>): void {
  const labels = { starting: '正在启动', ready: '正在运行', stopped: '已停止' };
  devStatus.value = result.state ? labels[result.state] : '状态未知';
  if (result.state === 'ready' && result.url) devStatus.value += ` · ${result.url}`;
  devLogs.value = result.logs ?? '';
}

async function refreshDevState(): Promise<void> {
  if (activeTab.value !== 'toolchain' || !health.value || engineBusy.value || !isTauriRuntime()) return;
  const version = ++engineVersion;
  try {
    const result = await runShadowEngine(projectRoot.value, 'get_runtime_logs');
    if (version === engineVersion) displayDevState(result);
  } catch {
    if (version === engineVersion) devStatus.value = '无法读取开发服务状态';
  }
}

async function runEngine(action: ShadowEngineAction) {
  const version = ++engineVersion;
  engineBusy.value = true;
  engineOutput.value = '';
  try {
    const result = await runShadowEngine(projectRoot.value, action);
    if (version !== engineVersion) return;
    if (action === 'run_shadow_build') engineOutput.value = result.compactText;
    else {
      displayDevState(result);
      showDevLogs.value = action === 'get_runtime_logs';
    }
  } catch (err) {
    if (version === engineVersion) engineOutput.value = String(err);
  } finally {
    if (version === engineVersion) engineBusy.value = false;
  }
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
const darkMode = ref(localStorage.getItem('quiteer-loom:theme') === 'dark');
function toggleDarkMode(): void {
  darkMode.value = !darkMode.value;
  document.documentElement.setAttribute('data-theme', darkMode.value ? 'dark' : 'light');
  localStorage.setItem('quiteer-loom:theme', darkMode.value ? 'dark' : 'light');
}
const selfCheck = ref<StartupSelfCheckResult | null>(null);
const selfCheckError = ref('');
const checkingStartup = ref(false);
const confirmDialog = ref<{
  open: boolean;
  title: string;
  message: string;
  confirmLabel: string;
  danger: boolean;
  onConfirm: (() => void | Promise<void>) | null;
}>({
  open: false,
  title: '',
  message: '',
  confirmLabel: '确认',
  danger: false,
  onConfirm: null,
});

function requestConfirm(opts: {
  title: string;
  message: string;
  confirmLabel?: string;
  danger?: boolean;
  onConfirm: () => void | Promise<void>;
}): void {
  confirmDialog.value = {
    open: true,
    title: opts.title,
    message: opts.message,
    confirmLabel: opts.confirmLabel ?? '确认执行',
    danger: Boolean(opts.danger),
    onConfirm: opts.onConfirm,
  };
}

async function acceptConfirmDialog(): Promise<void> {
  const fn = confirmDialog.value.onConfirm;
  confirmDialog.value.open = false;
  confirmDialog.value.onConfirm = null;
  if (fn) await fn();
}
const trayHintOpen = ref(false);
async function confirmHideMain(): Promise<void> {
  try {
    await hideMainToTray();
    trayHintOpen.value = false;
  } catch (err) { showToast(String(err)); }
}

async function triggerSelfCheck(manual = false): Promise<void> {
  if (!isTauriRuntime() || checkingStartup.value) return;
  checkingStartup.value = true;
  try {
    selfCheck.value = await runStartupSelfCheck();
    selfCheckError.value = '';
    if (manual) showToast(`启动自检完成：${selfCheck.value.items.filter(i => i.ok).length}/${selfCheck.value.items.length} 项通过`);
  } catch (err) {
    selfCheck.value = null;
    selfCheckError.value = `无法读取启动自检结果：${String(err)}`;
  } finally {
    checkingStartup.value = false;
  }
}
const integrationToggles = ref<typeof DEFAULT_AGENT_BUNDLE_OPTIONS>({ ...DEFAULT_AGENT_BUNDLE_OPTIONS });
const enabledIntegrationCount = computed(
  () => INTEGRATION_SWITCHES.filter((s) => integrationToggles.value[s.key]).length,
);
function toggleIntegration(key: keyof typeof DEFAULT_AGENT_BUNDLE_OPTIONS): void {
  integrationToggles.value[key] = !integrationToggles.value[key];
}
function enableAllIntegrations(): void {
  integrationToggles.value = { ...DEFAULT_AGENT_BUNDLE_OPTIONS };
  showToast('已全部开启 10 项集成能力');
}
const agentGuides = computed(() =>
  buildAgentAdapterGuides(projectRoot.value, integrationToggles.value),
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
  showToast(notificationsEnabled.value ? '已开启桌面系统通知' : '已静音桌面系统通知');
}

function pushNotify(title: string, body: string): void {
  if (notificationsEnabled.value) {
    void notifyDesktop(title, body);
  }
}

function showToast(msg: string): void {
  toastMessage.value = msg;
  if (toastTimer !== null) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    toastMessage.value = null;
  }, 2600);
}

const directoryPicker = ref<{ connect: boolean; path: string; error: string; busy: boolean } | null>(null);

function openDirectoryPicker(connect: boolean): void {
  directoryPicker.value = { connect, path: projectRoot.value, error: '', busy: false };
}

async function browseDirectory(): Promise<void> {
  const dialog = directoryPicker.value;
  if (!dialog || dialog.busy) return;
  dialog.busy = true;
  dialog.error = '';
  try {
    const picked = await pickWorkspaceDirectory(dialog.path);
    if (!picked.cancelled && picked.path) dialog.path = picked.path;
  } catch (err) {
    dialog.error = String(err);
  } finally { dialog.busy = false; }
}

async function confirmDirectory(): Promise<void> {
  const dialog = directoryPicker.value;
  if (!dialog || dialog.busy || !dialog.path) return;
  dialog.busy = true;
  dialog.error = '';
  try {
    const picked = await validateWorkspaceDirectory(dialog.path);
    if (dialog !== directoryPicker.value) return;
    await selectRegisteredWorkspace(picked.path, picked.name);
    directoryPicker.value = null;
    if (dialog.connect) {
      projectRoot.value = picked.path;
      await connectAndStart();
      void refreshShieldState();
    } else showToast(`已选中工作区：${picked.name}`);
  } catch (err) {
    dialog.error = String(err);
  } finally { dialog.busy = false; }
}

let connectionVersion = 0;
let observingDaemon = false;
let pollInFlight = false;
const scanning = ref(false);
const lintError = ref('');
let lintFailedAt = 0;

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
const isProjectVerified = computed(() => {
  const trimmed = projectRoot.value.trim();
  return Boolean(trimmed) && !errorMsg.value && (Boolean(health.value) || trimmed === verifiedProjectRoot.value);
});
const diagnosticSummary = computed(() => diagnosticNotice.value ||
  `${diagResult.value!.summary.errorCount} 错误 · ${diagResult.value!.summary.warningCount} 警告`);
const acceptanceReady = computed(() => !diagnosticNotice.value &&
  diagResult.value?.summary.errorCount === 0 && telemetry.value?.acceptanceReady);

function clearLiveState(): void {
  health.value = null;
  diagResult.value = null;
  telemetry.value = null;
  preflight.value = null;
  lastErrorCount = null;
  lastLoopSignature = '';
  lintError.value = '';
  ++engineVersion;
  engineBusy.value = false;
  devStatus.value = '';
  devLogs.value = '';
  showDevLogs.value = false;
  engineOutput.value = '';
}

watch(projectRoot, () => {
  ++connectionVersion;
  observingDaemon = false;
  loading.value = false;
  scanning.value = false;
  errorMsg.value = null;
  clearLiveState();
}, { flush: 'sync' });

async function refreshLiveState(project: string, version: number): Promise<void> {
  const [h, d, tel] = await Promise.allSettled([
    queryDaemonHealth(project), queryDiagnostics(project), queryTelemetry(project),
  ]);
  if (version !== connectionVersion) return;
  if (h.status === 'rejected') {
    clearLiveState();
    errorMsg.value = String(h.reason);
    await updateTrayStatus('未连接守护进程');
    return;
  }
  if (health.value?.pid !== h.value.pid) lintError.value = '';
  health.value = h.value;
  diagResult.value = d.status === 'fulfilled' ? d.value : null;
  const lint = diagResult.value?.engineStatus.lint;
  if (lintError.value && !scanning.value && lint?.status === 'ready' &&
      Date.parse(lint.lastUpdatedAt ?? '') > lintFailedAt) lintError.value = '';
  telemetry.value = tel.status === 'fulfilled' ? tel.value : null;
  errorMsg.value = d.status === 'rejected' ? String(d.reason) : null;
  await Promise.all([updateTrayStatus(diagnosticSummary.value), refreshDevState()]);
}

async function connectAndStart(): Promise<void> {
  const project = projectRoot.value.trim();
  if (!project) {
    showToast('请先点击顶部「选择目录」或粘贴真实的本地项目路径');
    return;
  }
  const version = ++connectionVersion;
  clearLiveState();
  loading.value = true;
  scanning.value = false;
  observingDaemon = true;
  errorMsg.value = null;
  try {
    await startManagedDaemon(project);
    if (version !== connectionVersion) return;
    const [, pf] = await Promise.all([refreshLiveState(project, version), runProjectPreflight(project).catch(() => null)]);
    if (version !== connectionVersion) return;
    preflight.value = pf;
    if (health.value) {
      verifiedProjectRoot.value = project;
      localStorage.setItem('quiteer_last_project', project);
      await selectRegisteredWorkspace(project);
      if (version !== connectionVersion) return;
      void refreshTodos();
      showToast(diagnosticNotice.value || '已连接守护进程并同步诊断');
    } else {
      observingDaemon = false;
    }
  } catch (err) {
    if (version !== connectionVersion) return;
    observingDaemon = false;
    errorMsg.value = String(err);
    await updateTrayStatus('未连接守护进程');
  } finally {
    if (version === connectionVersion) loading.value = false;
  }
}

async function stopCurrentDaemon(): Promise<void> {
  const version = ++connectionVersion;
  observingDaemon = false;
  scanning.value = false;
  loading.value = false;
  try {
    await stopManagedDaemon(projectRoot.value);
    if (version !== connectionVersion) return;
    clearLiveState();
    errorMsg.value = null;
    await updateTrayStatus('已停止');
    if (version === connectionVersion) showToast('已停止当前项目的后台守护进程');
  } catch (err) {
    if (version !== connectionVersion) return;
    observingDaemon = true;
    showToast(String(err));
  }
}

async function runLintNow(): Promise<void> {
  if (!health.value || scanning.value || loading.value) return;
  const project = projectRoot.value;
  const version = ++connectionVersion;
  scanning.value = true;
  lintError.value = '';
  try {
    await triggerIncrementalLint(project);
  } catch (err) {
    if (version === connectionVersion) {
      lintError.value = err instanceof Error ? err.message : String(err);
      lintFailedAt = Date.now();
    }
  }
  if (version !== connectionVersion) return;
  await refreshLiveState(project, version);
  if (version !== connectionVersion) return;
  scanning.value = false;
  const message = diagnosticNotice.value || `增量 Lint 扫描完成，${diagnosticSummary.value}`;
  showToast(message);
  pushNotify('Quiteer Loom 诊断', message);
  await updateTrayStatus(diagnosticSummary.value);
}

async function refreshPluginsAndTasks(): Promise<void> {
  const [plugins, tasks] = await Promise.all([
    discoverExternalPlugins(),
    queryTasks(projectRoot.value),
  ]);
  externalPlugins.value = plugins;
  taskList.value = tasks;
  if (tasks.length > 0) {
    selectedTask.value = await queryTaskPacketVersion(projectRoot.value, tasks[0].taskId);
  } else {
    selectedTask.value = null;
  }
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

async function selectTaskItem(taskId: string, version?: number): Promise<void> {
  const detail = await queryTaskPacketVersion(projectRoot.value, taskId, version);
  selectedTask.value = detail;
  if (detail) retentionCap.value = detail.maxVersions;
}

async function handleVersionAction(action: 'pin' | 'unpin' | 'delete' | 'prune'): Promise<void> {
  if (!selectedTask.value) return;
  const taskId = selectedTask.value.taskId;
  const ver = selectedTask.value.version;
  try {
    const res = await manageTaskVersion(projectRoot.value, taskId, action, ver, retentionCap.value);
    if (action === 'prune') {
      showToast(`已清理 ${res.removedVersions.length} 个超限旧版，释放 ${formatBytes(res.freedBytes)}`);
    } else if (action === 'pin') {
      showToast(`已固定 v${ver}（自动清理时跳过）`);
    } else if (action === 'unpin') {
      showToast(`已取消固定 v${ver}`);
    } else if (action === 'delete') {
      showToast(`已删除 v${ver}`);
    }
    await selectTaskItem(taskId);
  } catch (err) {
    showToast(err instanceof Error ? err.message : String(err));
  }
}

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
  installingSkillId.value = skill.id;
  try {
    await installCuratedSkill(projectRoot.value, skill.source, skill.skillFlag, skillGlobalScope.value);
    await refreshInstalledSkills();
    showToast(`已安装 Skill：${skill.name}`);
    pushNotify('精选 Skill 安装完成', `${skill.name} 已安装。`);
  } catch (err) {
    showToast(err instanceof Error ? err.message : String(err));
  } finally {
    installingSkillId.value = null;
  }
}

const GOLDEN_RULES_TEMPLATE = `# Quiteer Loom 全局协作协议
- 查栈：开局优先跑 \`shadow-check context\`（或 \`get_project_context\`），少翻配置文件。
- 防改崩：动公共模块前跑 \`shadow-check impact <file>\`；多文件重构前先 \`shadow-check snapshot\`。
- 质检：改完 \`.ts/.vue\` 跑 \`shadow-check <files> --fresh\`，改 Electron/Tauri 通信跑 \`shadow-check ipc-check\`，不跑冷启动全量 \`eslint\`/\`vue-tsc\`。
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
  try {
    const [wt, snaps] = await Promise.all([
      listGitWorktrees(projectRoot.value),
      listSafetySnapshots(projectRoot.value),
    ]);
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
    const bakNote = res.backupPath ? '（旧文件已自动备份为 .bak）' : '';
    showToast(`已写入 ${res.writtenPath}${bakNote}`);
    pushNotify('AI 工具配置写入成功', `${res.writtenPath}${bakNote}`);
  } catch (err) {
    showToast(err instanceof Error ? err.message : String(err));
  }
}

// 工作区人类待办队列（独立 Tiptap 富文本弹窗 + 剪贴板贴图 + 草稿自动保存）
const todos = ref<WorkspaceTodoItem[]>([]);
const todoFilter = ref<'all' | 'pending' | 'in-progress' | 'done'>('all');
const todoSearch = ref('');
const todoForm = ref<{
  project: string;
  todo: WorkspaceTodoItem | null;
  saving: boolean;
  error: string;
} | null>(null);
let todoQueryVersion = 0;
const hasTodoDraft = ref(false);
const lightboxSrc = ref<string | null>(null);
const todoDraftKey = computed(() => `quiteer-loom:todo-draft:${projectRoot.value || 'default'}`);

const pendingTodoCount = computed(() => todos.value.filter((t) => t.status !== 'done').length);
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
const selectedWorkspacePath = ref('');
const feishuSession = ref<FeishuSessionState>({ loggedIn: false });
const feishuQrModalOpen = ref(false);
async function refreshFeishuSession(): Promise<void> {
  feishuSession.value = await getFeishuSessionStatus();
}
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
const feishuLoggingIn = ref(false);
const feishuLoginError = ref('');
const feishuAppId = ref('');
const feishuAppSecret = ref('');
function openFeishuQrModal(): void {
  feishuLoginError.value = '';
  feishuQrModalOpen.value = true;
}
async function handleStartFeishuQr(): Promise<void> {
  feishuLoggingIn.value = true;
  feishuLoginError.value = '';
  try {
    feishuSession.value = await startRealFeishuQrLogin(feishuAppId.value, feishuAppSecret.value);
    feishuQrModalOpen.value = false;
    feishuAppSecret.value = '';
    showToast(`飞书扫码登录成功：${feishuSession.value.userName ?? '已授权'}（登录态已保存并自动续期）`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    feishuLoginError.value = msg;
    showToast(msg);
  } finally {
    feishuLoggingIn.value = false;
  }
}
function handleLogoutFeishu(): void {
  requestConfirm({
    title: '退出飞书登录？',
    message: '将清除本地保存的飞书登录会话，退出后 Harness 拉取或回填飞书表格前需要重新扫码。',
    confirmLabel: '确认退出',
    danger: true,
    onConfirm: async () => {
      await logoutFeishu();
      feishuSession.value = { loggedIn: false };
      showToast('已退出飞书登录');
    },
  });
}
const sourceKindFilter = ref<'all' | WorkspaceSourceKind>('all');
const sourceFormOpen = ref(false);
const editingSourceAlias = ref<string | null>(null);
const sourceDraft = ref<WorkspaceSourceItem>({
  alias: '',
  label: '',
  kind: 'feishu-table',
  pluginId: 'quiteer-plugin-feishu-tables',
  url: '',
  releaseVersion: '',
});

const selectedWorkspace = computed(
  () => workspaces.value.find((w) => w.path === selectedWorkspacePath.value),
);
const filteredWorkspaceSources = computed(() => {
  const list = selectedWorkspace.value?.sources ?? [];
  if (sourceKindFilter.value === 'all') return list;
  return list.filter((s) => s.kind === sourceKindFilter.value);
});

function sourceKindLabel(kind: WorkspaceSourceKind): string {
  if (kind === 'feishu-table') return '飞书表格';
  if (kind === 'lanhu') return '蓝湖原型';
  if (kind === 'mastergo') return 'MasterGo';
  return '自定义';
}

function defaultPluginForKind(kind: WorkspaceSourceKind): string {
  if (kind === 'feishu-table') return 'quiteer-plugin-feishu-tables';
  if (kind === 'lanhu') return 'quiteer-plugin-lanhu';
  if (kind === 'mastergo') return 'quiteer-plugin-mastergo';
  return 'custom-plugin';
}

let registryVersion = 0;
async function initWorkspaces(): Promise<void> {
  const version = ++registryVersion;
  const saved = await loadWorkspacesRegistry();
  if (version !== registryVersion) return;
  workspaces.value = saved;
  selectedWorkspacePath.value = (saved.find(ws => ws.path === projectRoot.value)
    ?? saved.find(ws => ws.path === selectedWorkspacePath.value) ?? (projectRoot.value ? undefined : saved[0]))?.path ?? '';
}

async function selectRegisteredWorkspace(path: string, name?: string): Promise<void> {
  ++registryVersion;
  let ws = workspaces.value.find(item => item.path === path);
  if (!ws) {
    ws = { id: `ws-${path}`, path, name: name || path.split(/[\\/]/).filter(Boolean).pop() || path, sources: [] };
    workspaces.value.unshift(ws);
    selectedWorkspacePath.value = ws.path;
    await saveWorkspacesRegistry(workspaces.value);
  } else selectedWorkspacePath.value = ws.path;
}

watch(projectRoot, path => {
  selectedWorkspacePath.value = workspaces.value.find(ws => ws.path === path)?.path ?? '';
}, { flush: 'sync' });

watch(selectedWorkspacePath, () => { sourceFormOpen.value = false; }, { flush: 'sync' });

function activateWorkspace(ws: RegisteredWorkspace): void {
  projectRoot.value = ws.path;
  selectedWorkspacePath.value = ws.path;
  showToast(`已切换当前激活工作区：${ws.name}`);
  void connectAndStart();
  void refreshShieldState();
}

async function handleDeleteWorkspace(target: RegisteredWorkspace): Promise<void> {
  requestConfirm({
    title: `移除工作区「${target.name}」？`,
    message: `移除目录 ${target.path} 的工作区登记及关联链接。宿主目录和待办将保留。`,
    confirmLabel: '确认移除',
    danger: true,
    onConfirm: async () => {
      const remaining = workspaces.value.filter((w) => w.path !== target.path);
      await saveWorkspacesRegistry(remaining);
      workspaces.value = remaining;
      if (selectedWorkspacePath.value === target.path) {
        selectedWorkspacePath.value = workspaces.value[0]?.path ?? '';
      }
      if (verifiedProjectRoot.value === target.path) {
        verifiedProjectRoot.value = '';
      }
      if (projectRoot.value === target.path) {
        projectRoot.value = workspaces.value[0]?.path ?? '';
        if (projectRoot.value) void connectAndStart();
        else localStorage.removeItem('quiteer_last_project');
      }
      showToast('已移除该工作区配置');
    },
  });
}

function openNewSourceForm(): void {
  editingSourceAlias.value = null;
  sourceDraft.value = {
    alias: '',
    label: '',
    kind: 'feishu-table',
    pluginId: 'quiteer-plugin-feishu-tables',
    url: '',
    releaseVersion: 'v2.4.0',
  };
  sourceFormOpen.value = true;
}

function openEditSourceForm(src: WorkspaceSourceItem): void {
  editingSourceAlias.value = src.alias;
  sourceDraft.value = { ...src };
  sourceFormOpen.value = true;
}

async function handleSaveSource(): Promise<void> {
  const ws = selectedWorkspace.value;
  if (!ws) return;
  const url = sourceDraft.value.url.trim();
  if (!url) {
    showToast('请填写飞书 / 蓝湖 / MasterGo 链接 URL');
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
  const idx = ws.sources.findIndex((s) => s.alias === targetKey);
  if (idx >= 0) ws.sources[idx] = item;
  else ws.sources.unshift(item);
  sourceFormOpen.value = false;
  await saveWorkspacesRegistry(workspaces.value);
  await saveWorkspaceSource(ws.path, item);
  showToast(`已保存到工作区「${ws.name}」：${item.label}`);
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
      ws.sources = ws.sources.filter((s) => s.alias !== alias);
      await saveWorkspacesRegistry(workspaces.value);
      await removeWorkspaceSource(ws.path, alias);
      showToast(`已移除链接 ${alias}`);
    },
  });
}

const todoReadError = ref('');
async function refreshTodos(): Promise<void> {
  const project = projectRoot.value;
  const version = ++todoQueryVersion;
  hasTodoDraft.value = Boolean(localStorage.getItem(todoDraftKey.value));
  if (!project.trim()) return;
  try {
    const list = await queryWorkspaceTodos(project);
    if (version !== todoQueryVersion) return;
    todos.value = list;
    todoReadError.value = '';
  } catch (error) {
    if (version !== todoQueryVersion) return;
    todos.value = [];
    todoReadError.value = String(error);
  }
}

watch(projectRoot, (_project, _previous, onCleanup) => {
  ++todoQueryVersion;
  todoReadError.value = '';
  todos.value = [];
  todoForm.value = null;
  hasTodoDraft.value = Boolean(localStorage.getItem(todoDraftKey.value));
  // The top bar also accepts typed paths. Invalidate immediately, query after typing.
  const timer = window.setTimeout(refreshTodos, 200);
  onCleanup(() => window.clearTimeout(timer));
}, { flush: 'sync' });

function openTodoModal(todo: WorkspaceTodoItem | null = null): void {
  if (todo && !todos.value.includes(todo)) return;
  todoForm.value = { project: projectRoot.value, todo, saving: false, error: '' };
}

async function handleTodoModalSubmit(payload: {
  creationKey: string;
  title: string;
  note?: string;
  contentHtml?: string;
  priority: 'high' | 'normal';
  status: 'pending' | 'in-progress' | 'done';
  attachments?: TodoAttachmentUpload[];
}): Promise<void> {
  const form = todoForm.value;
  if (!form || form.project !== projectRoot.value || form.saving) return;
  const project = form.project;
  if (!project.trim()) {
    form.error = '请先选择项目，当前输入可存为草稿。';
    return;
  }
  const draftKey = todoDraftKey.value;
  const draftAtSubmit = localStorage.getItem(draftKey);
  form.saving = true;
  form.error = '';
  try {
    if (form.todo) {
      await editWorkspaceTodoItem(project, {
        ...payload, id: form.todo.id, expectedRevision: form.todo.revision,
      });
    } else {
      await createWorkspaceTodo(project, payload);
      if (localStorage.getItem(draftKey) === draftAtSubmit) localStorage.removeItem(draftKey);
    }
    if (project === projectRoot.value) void refreshTodos();
    if (todoForm.value !== form) return;
    todoForm.value = null;
    showToast(form.todo ? `已更新待办 ${form.todo.id}` : '已创建工作区待办');
  } catch (err) {
    form.error = `当前输入已保留。 ${err instanceof Error ? err.message : String(err)}`;
    if (form.todo && project === projectRoot.value) void refreshTodos();
  } finally {
    form.saving = false;
  }
}

async function handleToggleTodoStatus(todo: WorkspaceTodoItem): Promise<void> {
  if (!todos.value.includes(todo)) return;
  const project = projectRoot.value;
  try {
    await editWorkspaceTodoItem(project, {
      id: todo.id,
      expectedRevision: todo.revision,
      status: todo.status === 'done' ? 'pending' : 'done',
    });
    if (project === projectRoot.value) void refreshTodos();
  } catch (err) {
    if (project === projectRoot.value) {
      void refreshTodos();
      showToast(`更新待办失败：${String(err)}`);
    }
  }
}

function handleDeleteTodo(todo: WorkspaceTodoItem): void {
  if (!todos.value.includes(todo)) return;
  const project = projectRoot.value;
  requestConfirm({
    title: `删除待办 ${todo.id}？`,
    message: `将从工作区「${project}」永久移除该待办，无法撤销。`,
    confirmLabel: '确认删除',
    danger: true,
    onConfirm: async () => {
      if (project !== projectRoot.value || !todos.value.some(item => item.id === todo.id)) {
        showToast('项目或待办已变化，已取消删除');
        return;
      }
      try {
        await removeWorkspaceTodoItem(project, todo.id);
        if (project === projectRoot.value) {
          void refreshTodos();
          showToast(`已删除待办 ${todo.id}`);
        }
      } catch (err) {
        if (project === projectRoot.value) showToast(`删除待办失败：${String(err)}`);
      }
    },
  });
}

const currentDetailTitle = computed(() => {
  if (activeTab.value === 'workspaces') return '工作区配置';
  if (activeTab.value === 'todos') return '工作区待办';
  if (activeTab.value === 'setup') return '一键接入 AI 工具';
  return DESKTOP_MODULES.find((m) => m.id === activeTab.value)?.name ?? '总览';
});

async function handlePopoutCurrent(): Promise<void> {
  const modId = activeTab.value;
  if (modId === 'overview') return;
  try {
    await popoutModuleWindow(modId, currentDetailTitle.value, projectRoot.value);
    if (!poppedModules.value.includes(modId)) {
      poppedModules.value.push(modId);
    }
    // 弹出独立窗口后，主窗口自动切回总览首页
    activeTab.value = 'overview';
    showToast(`已将「${currentDetailTitle.value}」弹出独立窗口，主窗已返回总览`);
  } catch (err) {
    showToast(err instanceof Error ? err.message : String(err));
  }
}

async function handleDockBack(): Promise<void> {
  if (!popoutModuleId.value) return;
  await dockBackModuleWindow(popoutModuleId.value);
}

function switchTab(id: string): void {
  activeTab.value = id;
  if (id === 'toolchain') void refreshDevState();
  if (id === 'todos') void refreshTodos();
  if (id === 'cockpit') void refreshShieldState();
  if (id === 'workspaces') void initWorkspaces();
  if (id === 'plugins-hub') void refreshPluginsAndTasks();
  if (id === 'port-radar') void refreshPorts();
  if (id === 'skills-hub') void refreshInstalledSkills();
  if (id === 'setup') void loadRules();
  if (id === 'git-safety') void refreshGitSafety();
}

onMounted(async () => {
  unlistenTray = await listenTrayEvents({
    onConfirmHide: popoutModuleId.value ? undefined : () => { trayHintOpen.value = true; },
    onQuickScan: () => void runLintNow(),
    onQuickSnapshot: () => void handleCreateSnapshot(),
    onNavigate: (tab) => switchTab(tab),
  });
  installedAgents.value = await detectInstalledAgents();
  runtimePrereqs.value = await detectRuntimePrereqs();
  void triggerSelfCheck(false);
  document.documentElement.setAttribute('data-theme', darkMode.value ? 'dark' : 'light');
  await initWorkspaces();
  if (!projectRoot.value.trim() && workspaces.value.length > 0) {
    projectRoot.value = workspaces.value[0].path;
    localStorage.setItem('quiteer_last_project', projectRoot.value);
  }
  void refreshFeishuSession();
  if (projectRoot.value.trim()) {
    installedSkills.value = await listInstalledSkills(projectRoot.value);
    void refreshTodos();
  }
  unlistenDock = await listenWindowDockBack((modId) => {
    poppedModules.value = poppedModules.value.filter((x) => x !== modId);
    // 子窗口回归/关闭时，主窗口自动切回该模块详情页
    switchTab(modId);
    showToast('独立窗口已回归主工作台详情页');
  });
  if (projectRoot.value.trim()) {
    await connectAndStart();
  }
  if (popoutModuleId.value) {
    switchTab(popoutModuleId.value);
  }
  pollTimer = window.setInterval(() => void pollLiveCockpit(), 4000);
});

function formatTime(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  } catch {
    return iso;
  }
}

function maxConvergenceError(): number {
  const list = telemetry.value?.convergenceHistory ?? [];
  return Math.max(1, ...list.map((p) => p.errorCount));
}

async function pollLiveCockpit(): Promise<void> {
  if (!observingDaemon || loading.value || scanning.value || pollInFlight) return;
  pollInFlight = true;
  const version = connectionVersion;
  try {
    await refreshLiveState(projectRoot.value, version);
    if (version !== connectionVersion || !health.value) return;
    const count = diagnosticNotice.value ? null : diagResult.value!.summary.errorCount;
    if (lastErrorCount !== null && lastErrorCount > 0 && count === 0) {
      pushNotify('Quiteer Loom · 全量错误已清零', '当前项目已完成的诊断结果为 0 错误。');
    }
    lastErrorCount = count;
    const topAlert = telemetry.value?.loopAlerts[0];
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
  } finally {
    pollInFlight = false;
  }
}

onUnmounted(() => {
  ++connectionVersion;
  unlistenTray?.();
  unlistenDock?.();
  if (pollTimer !== null) window.clearInterval(pollTimer);
});
</script>

<template>
  <div class="shell" :class="{ 'shell-popout': Boolean(popoutModuleId) }">
    <a class="skip-content" href="#workspace-content">跳到工作区内容</a>
    <aside v-if="!popoutModuleId" class="sidebar">
      <div class="brand">
        <svg class="brand-logo" viewBox="0 0 40 40" aria-hidden="true">
          <rect width="40" height="40" rx="10" fill="#F4F6F5" stroke="#E5E8E6" />
          <circle cx="21.5" cy="20.5" r="9.5" fill="none" stroke="#B7E1C8" stroke-width="3.6" />
          <line x1="25" y1="24" x2="31" y2="30" stroke="#2F855A" stroke-width="3.6" stroke-linecap="round" />
          <circle cx="19" cy="18.5" r="9.5" fill="none" stroke="#141715" stroke-width="3.6" />
          <line x1="22.5" y1="22" x2="28.5" y2="28" stroke="#141715" stroke-width="3.6" stroke-linecap="round" />
        </svg>
        <div>
          <div class="brand-title" translate="no">Quiteer Loom</div>
          <div class="brand-sub">
            {{ isTauriRuntime() ? '桌面工作台' : '工作台预览' }}
          </div>
        </div>
      </div>

      <nav class="nav" aria-label="主导航">
        <button v-for="group in navigation" :key="group.title" class="nav-item" type="button"
          :class="{ active: selectedGroup === group }" :aria-current="selectedGroup === group ? 'true' : undefined" @click="switchTab(group.tabs[0][0])">
          <span class="nav-mark" :class="'mark-' + group.tabs[0][0]" aria-hidden="true"></span>
          {{ group.title }}
        </button>
      </nav>

      <div class="sidebar-footer">
        <button class="notify-toggle" type="button" @click="toggleDarkMode">
          <span>{{ darkMode ? '☀ 切换浅色模式' : '☾ 切换夜间模式' }}</span>
          <span class="pill" :class="darkMode ? 'pill-green' : 'pill-muted'">{{ darkMode ? '夜间' : '浅色' }}</span>
        </button>
        <button
          class="notify-toggle"
          :title="notificationsEnabled ? '点击静音系统通知' : '点击开启系统通知'"
          @click="toggleNotifications"
        >
          <span>系统通知</span>
          <span class="pill" :class="notificationsEnabled ? 'pill-green' : 'pill-muted'">
            {{ notificationsEnabled ? '已开启' : '已静音' }}
          </span>
        </button>

        <div class="profile-card">
          <img src="./assets/quiteer-avatar.jpg" alt="" class="avatar" width="30" height="30" />
          <div class="profile-info">
            <div class="profile-name">Quiteer</div>
            <div class="profile-sub">零污染 · 宿主严格只读</div>
          </div>
        </div>
      </div>
    </aside>

    <main class="main" id="workspace-content" tabindex="-1">
      <header v-if="popoutModuleId" class="topbar popout-topbar">
        <div class="detail-left">
          <span class="mini-dot" />
          <h1 class="detail-title">{{ currentDetailTitle }} · 独立窗口</h1>
        </div>
        <button class="btn btn-soft" @click="handleDockBack">↙ 回归主窗口</button>
      </header>

      <header v-else class="topbar">
        <label for="project-path" class="project-label">项目目录</label>
        <input
          id="project-path" name="project-path" autocomplete="off" :spellcheck="false"
          v-model="projectRoot"
          class="project-input"
          placeholder="粘贴本地项目的绝对路径…"
          @keyup.enter="connectAndStart"
        />
        <button class="btn btn-soft" type="button" title="打开系统目录选择器选择本地项目" @click="openDirectoryPicker(true)">
          选择目录
        </button>
        <button class="btn btn-primary" :disabled="loading || !projectRoot.trim()" @click="connectAndStart">
          {{ loading ? '启动中…' : health ? '刷新同步' : '一键启动并连接' }}
        </button>
        <button v-if="health" class="btn" title="停止当前项目后台守护进程" @click="stopCurrentDaemon">
          停止
        </button>
      </header>

      <nav v-if="!popoutModuleId" class="detail-bar shadow-subnav" :aria-label="selectedGroup.title">
        <button v-for="[id, label] in selectedGroup.tabs" :key="id" class="btn btn-sm"
          :class="{ 'btn-primary': activeTab === id }" :aria-current="activeTab === id ? 'page' : undefined"
          @click="switchTab(id)">{{ label }}</button>
      </nav>

      <!-- 详情页统一面包屑 + 弹出独立窗口操作条 -->
      <div v-if="!popoutModuleId && activeTab !== 'overview'" class="detail-bar">
        <div class="detail-left">
          <button class="btn" @click="switchTab('overview')">← 返回总览</button>
          <h1 class="detail-title">{{ currentDetailTitle }}</h1>
        </div>
        <button
          class="btn btn-soft"
          title="弹出独立窗口展示本详情页，主窗口将自动回到总览首页"
          @click="handlePopoutCurrent"
        >
          ↗ 弹出独立窗口
        </button>
      </div>

      <!-- 主窗口总览首页（干净网格卡片入口） -->
      <section v-if="activeTab === 'overview'" class="content overview">
        <header class="overview-heading">
          <h1>{{ popoutModuleId ? '工作台' : '总览' }}</h1>
          <span class="connection-state"><i class="mini-dot" :class="{ muted: !health }" aria-hidden="true" />
            {{ health ? '守护进程已连接' : loading ? '连接中…' : '守护进程未连接' }}
          </span>
        </header>
        <div v-if="selfCheck || selfCheckError" class="card startup-check" :aria-busy="checkingStartup">
          <div class="header-actions" style="justify-content: space-between; flex-wrap: wrap; gap: 8px">
            <p v-if="selfCheckError" role="alert">{{ selfCheckError }}</p>
            <div v-else-if="selfCheck" class="header-actions">
              <span class="pill" :class="selfCheck.ok ? 'pill-green' : 'pill-muted'">
                {{ selfCheck.ok ? '启动自检通过' : '启动自检有提醒' }} ({{ selfCheck.items.filter((i) => i.ok).length }}/{{ selfCheck.items.length }})
              </span>
              <span v-for="item in selfCheck.items" :key="item.id" class="pill" :class="item.ok ? 'pill-green' : 'pill-muted'" :title="item.detail">
                {{ item.ok ? '✓' : '!' }} {{ item.label }}
              </span>
            </div>
            <button class="btn btn-sm" type="button" :disabled="checkingStartup" @click="triggerSelfCheck(true)">重新自检</button>
          </div>
        </div>
        <div class="project-brief">
          <div>
            <h2>{{ !projectRoot.trim() ? '连接你的本地项目' : isProjectVerified ? '当前项目' : '当前输入路径' }}</h2>
            <p v-if="projectRoot.trim()" class="project-location">{{ projectRoot }}</p>
            <p v-else>在顶部选择项目目录，即可查看待办、运行诊断和启动开发服务。</p>
          </div>
          <button class="btn btn-soft" type="button" @click="switchTab('setup')">一键接入 AI 工具</button>
        </div>

        <div v-if="errorMsg" class="tip-banner tip-alert" role="alert">
          <div class="tip-title">项目连接失败</div>
          <div class="tip-body">{{ errorMsg }}</div>
        </div>

        <div v-if="isProjectVerified" class="stats-grid">
          <div v-if="telemetry" class="stat-card">
            <div class="stat-label">累计 Agent 调用</div>
            <div class="stat-value">{{ telemetry.totalCalls }} 次</div>
            <div class="stat-sub">Codex {{ telemetry.byCaller.codex ?? 0 }} · 反重力 {{ telemetry.byCaller.antigravity ?? 0 }}</div>
          </div>
          <div v-if="telemetry" class="stat-card">
            <div class="stat-label">平均响应延迟</div>
            <div class="stat-value"><span class="mini-dot" />{{ telemetry.avgLatencyMs }} ms</div>
            <div class="stat-sub">Unix Socket / Named Pipe</div>
          </div>
          <div v-if="telemetry" class="stat-card">
            <div class="stat-label">累计节省上下文</div>
            <div class="stat-value">~{{ telemetry.totalTokensSaved.toLocaleString() }} Tokens</div>
            <div class="stat-sub">极简诊断与任务包压缩</div>
          </div>
          <div class="stat-card">
            <div class="stat-label">当前项目诊断</div>
            <div class="stat-value">{{ diagnosticSummary }}</div>
            <div v-if="telemetry?.loopAlerts.length" class="stat-sub">{{ telemetry.loopAlerts.length }} 项死循环预警</div>
            <button v-if="health" class="btn btn-sm" type="button" @click="switchTab('toolchain')">查看诊断</button>
          </div>
        </div>

        <h2 class="overview-section-title">工具目录</h2>
        <div class="hub-grid">
          <button
            v-for="mod in DESKTOP_MODULES"
            :key="mod.id"
            class="hub-card"
            @click="switchTab(mod.id)"
          >
            <div class="hub-card-top">
              <span class="card-title">{{ mod.name }}</span>
              <span v-if="poppedModules.includes(mod.id)" class="pill pill-green">独立窗口中 ↗</span>
              <span v-else class="pill pill-muted">{{ mod.badge }}</span>
            </div>
            <div class="hub-card-desc">{{ mod.description }}</div>

          </button>


        </div>
      </section>

      <!-- 0. AI 托管驾驶舱详情页 -->
      <section v-else-if="activeTab === 'cockpit'" class="content">
        <div class="card">
          <div class="card-header">
            <div>
              <div class="card-title">v0.2.0 跨会话文件互斥锁（PreToolUse 毫秒级硬拦截）</div>
              <div class="card-meta">单目录多开会话时自动持有 10 分钟文件租约，其他会话试图改同一文件将被 <code>shadow-check guard</code> 以退出码 2 拦截。</div>
            </div>
            <div class="header-actions">
              <button class="btn btn-sm" type="button" @click="refreshShieldState">刷新锁表</button>
              <button v-if="fileLocks.length > 0" class="btn btn-sm" type="button" @click="handleForceUnlock(undefined, true)">全部解锁</button>
            </div>
          </div>
          <div v-if="fileLocks.length === 0" class="empty-hint">当前无活跃文件锁，所有文件均可安全编辑</div>
          <div v-for="lk in fileLocks" :key="lk.file" class="todo-row">
            <div style="flex: 1; min-width: 0">
              <div class="todo-title-line">
                <span class="pill pill-green">{{ lk.caller }}:{{ lk.sessionId }}</span>
                <strong class="mono">{{ lk.file }}</strong>
              </div>
            </div>
            <button class="btn btn-sm" type="button" @click="handleForceUnlock(lk.file, false)">强制解锁</button>
          </div>
        </div>

        <div v-if="branchOverlaps.length > 0" class="card">
          <div class="card-header">
            <div class="card-title">多分支 / Worktree 重叠文件红灯表 ({{ branchOverlaps.length }})</div>
          </div>
          <div v-for="ov in branchOverlaps" :key="ov.file" class="todo-row">
            <div style="flex: 1; min-width: 0">
              <div class="todo-title-line">
                <span class="pill" style="background: rgba(220,38,38,0.12); color: #dc2626">⚠ 重叠风险</span>
                <strong class="mono">{{ ov.file }}</strong>
              </div>
              <div class="todo-rich-body">同时修改方：{{ ov.branches.join(' × ') }}</div>
            </div>
          </div>
        </div>
        <div v-if="telemetry?.loopAlerts.length" class="tip-banner tip-alert">
          <div class="tip-title">死循环预警 · 检测到 Agent 在同一错误上连续打转</div>
          <div v-for="a in telemetry.loopAlerts" :key="`${a.file}-${a.code}`" class="tip-body">
            <strong>{{ a.lastCaller }}</strong> 在 <code>{{ a.file }}</code> [{{ a.code }}] 已连续重复 <strong>{{ a.repeatCount }} 次</strong>：{{ a.message }}
          </div>
        </div>

        <div v-else class="tip-banner tip-sage">
          <div class="tip-title">
            {{ acceptanceReady ? '托管状态 · 当前 0 错误，可随时验收' : '托管状态 · Codex / 反重力工具底座实时监控中' }}
          </div>
          <div class="tip-body">
            所有 Agent 调用的诊断、上下文与增量扫描均实时汇聚于此；顺畅运行时静默驻留托盘，仅在「清零可验收」或「同错卡死 ≥3 次」时弹窗提醒。
          </div>
        </div>

        <div v-if="telemetry" class="stats-grid">
          <div class="stat-card">
            <div class="stat-label">累计 Agent 调用</div>
            <div class="stat-value">{{ telemetry.totalCalls }} 次</div>
            <div class="stat-sub">
              Codex {{ telemetry.byCaller.codex ?? 0 }} · 反重力 {{ telemetry.byCaller.antigravity ?? 0 }}
            </div>
          </div>
          <div class="stat-card">
            <div class="stat-label">平均响应延迟</div>
            <div class="stat-value"><span class="mini-dot" />{{ telemetry.avgLatencyMs }} ms</div>
            <div class="stat-sub">Unix Socket / Named Pipe 毫秒级</div>
          </div>
          <div class="stat-card">
            <div class="stat-label">累计节省上下文</div>
            <div class="stat-value">~{{ telemetry.totalTokensSaved.toLocaleString() }} Tokens</div>
            <div class="stat-sub">极简纯文本压缩拦截冗长日志</div>
          </div>
          <div class="stat-card">
            <div class="stat-label">当前验收状态</div>
            <div class="stat-value">
              <span class="mini-dot" :class="{ muted: !acceptanceReady }" />
              {{ acceptanceReady ? '可验收 (0E)' : diagnosticSummary }}
            </div>
            <div class="stat-sub">死循环告警：{{ telemetry.loopAlerts.length }} 项</div>
          </div>
        </div>

        <div v-if="telemetry?.convergenceHistory.length" class="card">
          <div class="card-header">
            <div>
              <div class="card-title">错误收敛趋势</div>
              <div class="card-meta">越往右越新；柱体回落至淡绿底线表示本轮报错已清零</div>
            </div>
          </div>
          <div class="sparkline">
            <div
              v-for="(pt, idx) in telemetry.convergenceHistory"
              :key="idx"
              class="spark-col"
              :title="`${formatTime(pt.timestamp)} · ${pt.errorCount} 错误 / ${pt.warningCount} 警告`"
            >
              <div
                class="spark-bar"
                :class="pt.errorCount === 0 ? 'spark-ok' : 'spark-err'"
                :style="{ height: `${Math.max(12, Math.round((pt.errorCount / maxConvergenceError()) * 100))}%` }"
              />
              <span class="spark-num">{{ pt.errorCount }}</span>
            </div>
          </div>
        </div>

        <div class="card">
          <div class="card-header">
            <div>
              <div class="card-title">实时调用轨迹（Agent Activity Feed）</div>
              <div class="card-meta">透明查看 Codex 与反重力刚才用了什么工具、查了哪些文件、效果如何</div>
            </div>
            <button class="btn btn-soft" @click="pollLiveCockpit">刷新轨迹</button>
          </div>
          <div v-if="!telemetry?.recentEvents.length" class="desc">
            等待 Codex / Antigravity 触发首次工具调用...
          </div>
          <table v-else class="clean-table">
            <thead>
              <tr>
                <th>时间</th>
                <th>来源 Agent</th>
                <th>调用工具</th>
                <th>目标文件</th>
                <th>耗时</th>
                <th>结果</th>
                <th>省流</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="ev in telemetry.recentEvents" :key="ev.id">
                <td class="mono muted-cell">{{ formatTime(ev.timestamp) }}</td>
                <td><span class="pill" :class="ev.caller === 'codex' || ev.caller === 'antigravity' ? 'pill-green' : 'pill-muted'">{{ ev.caller }}</span></td>
                <td class="mono">{{ ev.tool }}</td>
                <td class="mono muted-cell">{{ ev.files.length ? ev.files.join(', ') : (ev.note || '全项目') }}</td>
                <td class="mono">{{ ev.durationMs }}ms</td>
                <td>
                  <span class="pill" :class="ev.status === 'ok' ? 'pill-green' : 'pill-muted'">
                    {{ ev.errorCount === 0 ? '记录 0E' : `${ev.errorCount}E ${ev.warningCount}W` }}
                  </span>
                </td>
                <td class="mono muted-cell">-{{ ev.estimatedTokensSaved }}t</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <section v-else-if="activeTab === 'toolchain'" class="content">
        <div class="card">
          <div class="card-header">
            <div class="card-title">影子构建与开发服务</div>
            <div class="header-actions">
              <button class="btn btn-sm" :disabled="!health || engineBusy" @click="runEngine('run_shadow_build')">构建</button>
              <button class="btn btn-sm" :disabled="!health || engineBusy" @click="runEngine('start_shadow_dev')">启动开发服务</button>
              <button class="btn btn-sm" :disabled="!health || engineBusy" @click="runEngine('get_runtime_logs')">查看日志</button>
              <button class="btn btn-sm" :disabled="!health || engineBusy" @click="requestConfirm({ title: '停止开发服务？', message: '该项目的开发服务器及子进程将结束。', confirmLabel: '停止', onConfirm: () => runEngine('stop_shadow_dev') })">停止开发服务</button>
            </div>
          </div>
          <p v-if="engineBusy" role="status">正在执行…</p>
          <p v-if="devStatus" role="status">开发服务 · {{ devStatus }}</p>
          <details v-if="showDevLogs && devLogs" open>
            <summary>开发服务日志（含历史输出）</summary>
            <pre class="engine-output">{{ devLogs }}</pre>
          </details>
          <pre v-if="engineOutput" class="engine-output">{{ engineOutput }}</pre>
        </div>
        <div class="card">
          <div class="card-header">
            <div>
              <div class="card-title">影子守护进程（shadow-daemon）控制台</div>
              <div class="card-meta">
                {{ health ? `运行中 · PID ${health.pid} · Socket ${health.socketPath}` : '尚未连接守护进程；选择真实项目目录后点击右侧按钮启动。' }}
              </div>
            </div>
            <div class="header-actions">
              <span class="pill" :class="health ? 'pill-green' : 'pill-muted'">{{ health ? '已连接' : loading ? '连接中' : '未连接' }}</span>
              <button class="btn btn-primary btn-sm" type="button" :disabled="loading || !projectRoot.trim()" @click="connectAndStart">
                {{ loading ? '启动中…' : health ? '重新同步' : '启动守护进程' }}
              </button>
              <button v-if="health" class="btn btn-sm" type="button" :disabled="scanning" @click="runLintNow">增量 Lint</button>
              <button v-if="health" class="btn btn-sm" type="button" @click="stopCurrentDaemon">停止</button>
            </div>
          </div>
        </div>

        <div v-if="errorMsg" class="tip-banner tip-neutral">
          <div class="tip-title">守护进程连接提示</div>
          <div class="tip-body">{{ errorMsg }}</div>
        </div>

        <div v-if="preflight" class="tip-banner tip-sage">
          <div class="tip-title">项目环境体检（Preflight）</div>
          <div class="tip-body">
            栈识别：
            <strong>{{ [preflight.hasVue && 'Vue', preflight.hasElectron && 'Electron', preflight.hasTauri && 'Tauri'].filter(Boolean).join(' + ') || (preflight.hasTsconfig ? 'TypeScript' : '未检测到框架或 TypeScript 配置') }}</strong>
            · ESLint 模式：<code>{{ preflight.eslintMode }}</code>
            · 类型检查通道：<strong>{{ preflight.recommendedTypecheck }}</strong>
          </div>
        </div>

        <div v-if="health" class="stats-grid">
          <div class="stat-card">
            <div class="stat-label">快通道 Lint</div>
            <div class="stat-value"><span class="mini-dot" />{{ health.engines.lint.name }}</div>
            <div class="stat-sub">{{ health.engines.lint.status }}</div>
          </div>
          <div class="stat-card">
            <div class="stat-label">热通道 Typecheck</div>
            <div class="stat-value"><span class="mini-dot" />{{ health.engines.typecheck.name }}</div>
            <div class="stat-sub">{{ health.engines.typecheck.detail ?? health.engines.typecheck.status }}</div>
          </div>
          <div class="stat-card">
            <div class="stat-label">诊断汇总</div>
            <div class="stat-value">{{ diagnosticSummary }}</div>
            <div class="stat-sub">已有诊断涉及 {{ diagResult?.summary.totalFiles ?? 0 }} 个文件</div>
          </div>
          <div class="stat-card">
            <div class="stat-label">影子工作区</div>
            <div class="stat-value mono">{{ health.projectHash }}</div>
            <div class="stat-sub">关窗自动最小化到托盘</div>
          </div>
        </div>

        <div class="card">
          <div class="card-header">
            <div>
              <div class="card-title">极简诊断输出</div>
              <div class="card-meta">与 MCP 及 Rust shadow-check 喂给 AI 的内容完全一致</div>
            </div>

          </div>
          <pre class="code-box">{{ diagnosticNotice }}<template v-if="diagResult && (!diagnosticNotice || diagResult.diagnostics.length)">{{ diagnosticNotice ? '\n' : '' }}{{ diagResult.compactText }}</template></pre>
        </div>
      </section>

      <section v-else-if="activeTab === 'workspaces'" class="content">
        <div class="tip-banner">
          <div class="tip-title">多工作区链接配置中心（按本地目录隔离 · 支持同工作区配置多条链接与版本号备注）</div>
          <div class="tip-body">
            点击「+ 选择目录添加工作区」读取本地项目目录；每个工作区可整合多条飞书表格、蓝湖原型、MasterGo 链接并自由备注版本号，保存后自动同步至对应工作区的 <code>sources.json</code> 供 Harness 拉取。
          </div>
        </div>

        <div class="card" style="padding: 12px 16px; margin-bottom: 12px">
          <div class="header-actions" style="justify-content: space-between; flex-wrap: wrap; gap: 10px">
            <div class="header-actions" style="flex-wrap: wrap; gap: 8px">
              <span class="pill" :class="feishuSession.loggedIn ? 'pill-green' : 'pill-muted'">
                {{ feishuSession.loggedIn ? `飞书已登录 · ${feishuSession.userName || 'Quiteer'}（自动续期）` : '飞书未登录（无需填密钥）' }}
              </span>
              <span class="card-meta">飞书表格能力已内置，扫码一次即可持久化登录态，供所有工作区共用。</span>
            </div>
            <div class="header-actions">
              <button v-if="!feishuSession.loggedIn" class="btn btn-primary btn-sm" type="button" @click="openFeishuQrModal">飞书扫码登录</button>
              <button v-else class="btn btn-sm" type="button" @click="handleLogoutFeishu">退出飞书登录</button>
            </div>
          </div>
        </div>

        <ModalLayer v-if="feishuQrModalOpen" class="todo-modal-mask" style="z-index: 960" role="dialog" aria-labelledby="feishu-qr-title" @dismiss="feishuQrModalOpen = false">
          <div class="confirm-dialog" style="max-width: 460px; width: 92vw">
            <div id="feishu-qr-title" class="confirm-title">使用飞书 App 扫码登录</div>
            <div class="confirm-body">
              点击「打开飞书扫码页」后，将在本地启动 <code>http://127.0.0.1:41928/feishu/callback</code> 回调监听并自动打开系统浏览器前往飞书官方授权页。授权完成后凭据将安全保存至 <code>~/.config/quiteer-loom/secrets/</code> 并自动续期。
            </div>
            <div v-if="feishuLoginError" class="tip-banner tip-alert" role="alert" style="margin-bottom: 12px">
              <div class="tip-title">飞书登录未完成</div>
              <div class="tip-body">{{ feishuLoginError }}</div>
            </div>
            <details style="margin-bottom: 14px; text-align: left">
              <summary class="card-meta" style="cursor: pointer; user-select: none">自定义飞书应用凭证（如未内置默认 OAuth 应用时填写）</summary>
              <div class="field-stack" style="margin-top: 8px; display: grid; gap: 8px">
                <input v-model="feishuAppId" class="input" type="text" placeholder="App ID（例如 cli_xxxxxxxx）" />
                <input v-model="feishuAppSecret" class="input" type="password" placeholder="App Secret" />
                <span class="card-meta">需在飞书开放平台应用安全设置中添加重定向 URL：<code>http://127.0.0.1:41928/feishu/callback</code></span>
              </div>
            </details>
            <div class="confirm-actions">
              <button class="btn btn-sm" type="button" @click="feishuQrModalOpen = false">取消</button>
              <button class="btn btn-primary btn-sm" type="button" :disabled="feishuLoggingIn" @click="handleStartFeishuQr">{{ feishuLoggingIn ? '等待浏览器授权回调中…' : '打开飞书扫码页' }}</button>
            </div>
          </div>
        </ModalLayer>

        <div class="split-workbench">
          <div class="card">
            <div class="card-header">
              <div class="card-title">工作区列表 ({{ workspaces.length }})</div>
              <button class="btn btn-primary btn-sm" type="button" @click="openDirectoryPicker(false)">+ 选择目录</button>
            </div>
            <div v-if="workspaces.length === 0" class="empty-hint">
              尚未添加本地工作区，点击右上角「+ 选择目录」接入你的第一个真实项目
            </div>
            <div
              v-for="ws in workspaces"
              :key="ws.path"
              class="task-row"
              :class="{ active: selectedWorkspace?.path === ws.path }"
            >
              <button class="workspace-select" type="button" :aria-pressed="selectedWorkspacePath === ws.path"
                @click="selectedWorkspacePath = ws.path">
                <span class="task-row-top"><strong>{{ ws.name }}</strong>
                <span class="pill" :class="projectRoot === ws.path ? 'pill-green' : 'pill-muted'">
                  {{ projectRoot === ws.path ? '当前激活' : `${ws.sources.length} 链接` }}
                </span>
                </span>
                <span class="task-row-meta mono">{{ ws.path }}</span>
              </button>
              <div class="header-actions" style="margin-top: 6px">
                <button v-if="projectRoot !== ws.path" class="btn btn-sm" type="button" @click.stop="activateWorkspace(ws)">设为当前</button>
                <button class="btn btn-sm" type="button" @click.stop="handleDeleteWorkspace(ws)">移除</button>
              </div>
            </div>
          </div>

          <div v-if="selectedWorkspace" class="card">
            <div class="card-header">
              <div>
                <div class="card-title">{{ selectedWorkspace.name }} · 外部链接 ({{ selectedWorkspace.sources.length }})</div>
                <div class="card-meta mono">{{ selectedWorkspace.path }}</div>
              </div>
              <button class="btn btn-primary btn-sm" type="button" @click="openNewSourceForm">+ 添加链接</button>
            </div>

            <div class="header-actions" style="margin-bottom: 10px; flex-wrap: wrap">
              <button class="btn btn-sm" :class="{ 'btn-primary': sourceKindFilter === 'all' }" @click="sourceKindFilter = 'all'">全部 ({{ selectedWorkspace.sources.length }})</button>
              <button class="btn btn-sm" :class="{ 'btn-primary': sourceKindFilter === 'feishu-table' }" @click="sourceKindFilter = 'feishu-table'">飞书表格</button>
              <button class="btn btn-sm" :class="{ 'btn-primary': sourceKindFilter === 'lanhu' }" @click="sourceKindFilter = 'lanhu'">蓝湖原型</button>
              <button class="btn btn-sm" :class="{ 'btn-primary': sourceKindFilter === 'mastergo' }" @click="sourceKindFilter = 'mastergo'">MasterGo</button>
            </div>

            <div v-if="sourceFormOpen" class="card" style="background: var(--bg-code); margin-bottom: 12px">
              <div class="header-actions" style="flex-wrap: wrap; gap: 8px; margin-bottom: 8px">
                <select v-model="sourceDraft.kind" aria-label="链接类型" name="kind" class="ver-select" @change="sourceDraft.pluginId = defaultPluginForKind(sourceDraft.kind)">
                  <option value="feishu-table">飞书表格 / Bug 表</option>
                  <option value="lanhu">蓝湖原型</option>
                  <option value="mastergo">MasterGo 设计稿</option>
                  <option value="custom">自定义</option>
                </select>
                <input v-model="sourceDraft.label" aria-label="链接名称" name="label" class="project-input" style="flex: 1; min-width: 140px" placeholder="链接名称（如：2.4.0 结算页原型）" />
                <input v-model="sourceDraft.releaseVersion" aria-label="版本号备注" name="releaseVersion" class="project-input" style="max-width: 130px" placeholder="版本号备注 (v2.4.0)" />
                <input v-model="sourceDraft.alias" aria-label="短别名" name="alias" class="project-input" style="max-width: 140px" placeholder="短别名 (lanhu-240)" />
              </div>
              <div class="header-actions" style="flex-wrap: wrap; gap: 8px">
                <input v-model="sourceDraft.url" aria-label="完整链接" name="url" class="project-input" style="flex: 1; min-width: 240px" placeholder="粘贴飞书表格 / 蓝湖项目 / MasterGo 页面完整链接..." />
                <button class="btn btn-primary btn-sm" type="button" @click="handleSaveSource">保存链接</button>
                <button class="btn btn-sm" type="button" @click="sourceFormOpen = false">取消</button>
              </div>
            </div>

            <div v-if="filteredWorkspaceSources.length === 0" class="empty-hint">该工作区下暂无对应链接，点右上角「+ 添加链接」录入</div>
            <div v-for="src in filteredWorkspaceSources" :key="src.alias" class="todo-row">
              <div style="flex: 1; min-width: 0">
                <div class="todo-title-line">
                  <span class="pill pill-green">{{ sourceKindLabel(src.kind) }}</span>
                  <span class="pill pill-muted">{{ src.releaseVersion }}</span>
                  <strong>{{ src.label }}</strong>
                  <code>{{ src.alias }}</code>
                </div>
                <div class="todo-rich-body" style="word-break: break-all">{{ src.url }}</div>
              </div>
              <div class="header-actions">
                <button class="btn btn-sm" type="button" @click="openEditSourceForm(src)">编辑</button>
                <button class="btn btn-sm" type="button" @click="handleDeleteSource(src.alias)">删除</button>
              </div>
            </div>
          </div>

          <div v-else class="card">
            <div class="card-header">
              <div class="card-title">还没有选中的工作区</div>
            </div>
            <div class="empty-hint" style="padding: 28px 16px">
              请先点击左侧「+ 选择目录」添加本地项目目录；添加后即可按项目隔离管理飞书表格、蓝湖原型与 MasterGo 链接，零污染宿主仓库。
            </div>
          </div>
        </div>
      </section>

      <section v-else-if="activeTab === 'todos'" class="content">
        <div class="tip-banner">
          <div class="tip-title">工作区待办队列 · 独立 Tiptap 富文本弹窗录入（0 污染宿主仓库）</div>
          <div class="tip-body">
            支持富文本排版、草稿自动保存与剪贴板直接贴图；图片按 SHA-256 去重存入影子缓存 <code>assets-pool/</code>，Harness 调 <code>list_todos</code> 即可看图处理。
          </div>
        </div>

        <div class="card">
          <div class="card-header">
            <div class="header-actions">
              <button class="btn btn-primary" type="button" @click="openTodoModal()">+ 新增待办</button>
              <button v-if="hasTodoDraft" class="btn btn-soft btn-sm" type="button" @click="openTodoModal()">继续草稿</button>
              <button class="btn btn-sm" :class="{ 'btn-primary': todoFilter === 'all' }" @click="todoFilter = 'all'">全部 ({{ todos.length }})</button>
              <button class="btn btn-sm" :class="{ 'btn-primary': todoFilter === 'pending' }" @click="todoFilter = 'pending'">待处理 ({{ pendingTodoCount }})</button>
              <button class="btn btn-sm" :class="{ 'btn-primary': todoFilter === 'done' }" @click="todoFilter = 'done'">已完成</button>
            </div>
            <input v-model="todoSearch" aria-label="搜索待办" name="todoSearch" class="project-input" style="max-width: 220px" placeholder="搜索待办…" />
          </div>

          <div v-if="todoReadError" class="empty-hint" role="alert">{{ todoReadError }}</div>
          <div v-else-if="filteredTodos.length === 0" class="empty-hint">当前筛选条件下暂无待办，点左上角「+ 新增待办」录入</div>
          <div v-for="t in filteredTodos" :key="t.id" class="todo-row">
            <button class="btn btn-sm" :aria-label="(t.status === 'done' ? '恢复待办：' : '完成待办：') + t.title" @click="handleToggleTodoStatus(t)">
              {{ t.status === 'done' ? '✓' : '○' }}
            </button>
            <div style="flex: 1; min-width: 0">
              <div class="todo-title-line" :style="t.status === 'done' ? 'text-decoration: line-through; opacity: .55' : ''">
                <code>{{ t.id }}</code>
                <span v-if="t.priority === 'high'" class="pill pill-green">P1 高优</span>
                <strong>{{ t.title }}</strong>
              </div>
              <div v-if="t.contentHtml" class="todo-rich-body" v-html="t.contentHtml" />
              <div v-else-if="t.note" class="todo-rich-body">{{ t.note }}</div>
              <div v-if="t.attachments && t.attachments.length > 0" class="att-strip">
                <div v-for="att in t.attachments" :key="att.id" class="att-thumb">
                  <button v-if="att.previewUrl" type="button" class="preview-thumb" :aria-label="'预览 ' + att.name" @click="lightboxSrc = att.previewUrl">
                    <img :src="att.previewUrl" :alt="att.name" width="72" height="54" />
                  </button>
                  <span v-else class="att-path-chip" :title="att.path">🖼 {{ att.name }}</span>
                </div>
              </div>
            </div>
            <div class="header-actions">
              <button class="btn btn-sm" @click="openTodoModal(t)">编辑</button>
              <button class="btn btn-sm" @click="handleDeleteTodo(t)">删除</button>
            </div>
          </div>
        </div>

        <TodoComposerModal
          :key="todoDraftKey"
          :open="todoForm !== null"
          :saving="todoForm?.saving ?? false"
          :save-error="todoForm?.error"
          :editing-todo="todoForm?.todo"
          :draft-key="todoDraftKey"
          @close="todoForm = null"
          @submit="handleTodoModalSubmit"
          @draft-change="(v) => (hasTodoDraft = v)"
          @preview-image="(src) => (lightboxSrc = src)"
        />

        <ModalLayer v-if="lightboxSrc" class="lightbox-mask" aria-label="预览截图" @dismiss="lightboxSrc = null">
          <button class="preview-thumb zoom-out" type="button" aria-label="收起截图" @click="lightboxSrc = null">
            <img :src="lightboxSrc" class="lightbox-img" alt="预览截图" />
          </button>
          <button class="btn lightbox-close" type="button" autofocus @click="lightboxSrc = null">关闭预览</button>
        </ModalLayer>
      </section>

      <section v-else-if="activeTab === 'plugins-hub'" class="content">
        <div class="tip-banner tip-sage">
          <div class="tip-title">插件底座与任务包归档中心（飞书 / 蓝湖 / MasterGo）</div>
          <div class="tip-body">
            自动发现随包内置与用户扩展插件，将外部表格或设计稿清洗为极简任务包；支持版本固定、历史清理与智能分块派发给 Codex / 反重力。
          </div>
        </div>

        <div class="card">
          <div class="card-header">
            <div>
              <div class="card-title">已发现插件 ({{ externalPlugins.length }})</div>
              <div class="card-meta">内置飞书表格模块随安装包自动加载，更多插件可放入 ~/.config/quiteer-loom/plugins/</div>
            </div>
            <button class="btn btn-sm" type="button" @click="refreshPluginsAndTasks">刷新插件与任务包</button>
          </div>
          <div v-if="externalPlugins.length === 0" class="empty-hint">暂未发现外部插件，点击右上角刷新或在「工作区配置」中完成飞书扫码后拉取任务</div>
          <div v-for="plg in externalPlugins" :key="plg.id" class="todo-row">
            <div style="flex: 1; min-width: 0">
              <div class="todo-title-line">
                <strong>{{ plg.name }}</strong>
                <code>{{ plg.id }}</code>
                <span class="pill pill-green">v{{ plg.version }}</span>
              </div>
              <div class="todo-rich-body">{{ plg.description }}</div>
            </div>
          </div>
        </div>

        <div class="split-workbench">
          <div class="card">
            <div class="card-header">
              <div class="card-title">任务包列表 ({{ taskList.length }})</div>
            </div>
            <div v-if="taskList.length === 0" class="empty-hint">当前工作区暂无已拉取的任务包</div>
            <div
              v-for="item in taskList"
              :key="item.taskId"
              class="task-row"
              :class="{ active: selectedTask?.taskId === item.taskId }"
              style="cursor: pointer"
              @click="selectTaskItem(item.taskId)"
            >
              <div class="task-row-top">
                <strong>{{ item.title || item.taskId }}</strong>
                <span class="pill pill-green">{{ item.kind }}</span>
              </div>
              <div class="task-row-meta mono">{{ item.taskId }} · {{ item.sourcePlugin }} · ~{{ item.estimatedTokens }}t</div>
            </div>
          </div>

          <div class="card">
            <div v-if="!selectedTask" class="empty-hint" style="padding: 28px 16px">选择左侧任务包查看清洗后的条目详情与分块派发指令</div>
            <template v-else>
              <div class="card-header">
                <div>
                  <div class="card-title">{{ selectedTask.title || selectedTask.taskId }} (v{{ selectedTask.version }})</div>
                  <div class="card-meta">共 {{ parsedTaskRows.length }} 条 · 累计占用 {{ formatBytes(selectedTask.totalSizeBytes) }}</div>
                </div>
                <div class="header-actions">
                  <button class="btn btn-sm" type="button" @click="autoChunkRows">智能勾选 3 条</button>
                  <button class="btn btn-primary btn-sm" type="button" :disabled="selectedChunkIds.length === 0" @click="copyBatchDispatch">
                    复制派发指令 ({{ selectedChunkIds.length }})
                  </button>
                  <button class="btn btn-sm" type="button" @click="handleVersionAction(selectedTask.versions.find((v) => v.version === selectedTask?.version)?.pinned ? 'unpin' : 'pin')">
                    {{ selectedTask.versions.find((v) => v.version === selectedTask?.version)?.pinned ? '取消固定' : '固定版本' }}
                  </button>
                  <button class="btn btn-sm" type="button" @click="handleVersionAction('prune')">清理旧版</button>
                </div>
              </div>
              <div class="header-actions" style="margin-bottom: 10px; justify-content: space-between; flex-wrap: wrap; gap: 8px">
                <div class="header-actions">
                  <button class="btn btn-sm" :class="{ 'btn-primary': taskViewMode === 'grid' }" @click="taskViewMode = 'grid'">卡片</button>
                  <button class="btn btn-sm" :class="{ 'btn-primary': taskViewMode === 'list' }" @click="taskViewMode = 'list'">列表</button>
                  <button class="btn btn-sm" :class="{ 'btn-primary': taskViewMode === 'raw' }" @click="taskViewMode = 'raw'">纯文本</button>
                </div>
                <input v-model="taskSearch" aria-label="筛选任务" name="taskSearch" class="project-input" style="max-width: 220px" placeholder="筛选任务条目…" />
              </div>
              <pre v-if="taskViewMode === 'raw'" class="code-box">{{ selectedTask.compactText }}</pre>
              <div v-else>
                <div v-for="row in parsedTaskRows" :key="row.id" class="todo-row" style="cursor: pointer" @click="toggleChunkRow(row.id)">
                  <span class="pill" :class="selectedChunkIds.includes(row.id) ? 'pill-green' : 'pill-muted'">
                    {{ selectedChunkIds.includes(row.id) ? '✓ 已选' : '○' }}
                  </span>
                  <div style="flex: 1; min-width: 0">
                    <div class="todo-title-line"><code>{{ row.id }}</code><strong>{{ row.title }}</strong></div>
                  </div>
                </div>
              </div>
            </template>
          </div>
        </div>
      </section>

      <section v-else-if="activeTab === 'port-radar'" class="content">
        <div class="card">
          <div class="card-header">
            <div>
              <div class="card-title">端口与进程雷达 ({{ ports.length }})</div>
              <div class="card-meta">实时扫描本机开发监听端口，一键清理卡死的 Vite / Electron / Node 僵尸进程。</div>
            </div>
            <button class="btn btn-primary btn-sm" type="button" @click="refreshPorts">重新扫描端口</button>
          </div>
          <div v-if="ports.length === 0" class="empty-hint">暂无检测到开发监听端口，点击右上角「重新扫描端口」刷新</div>
          <table v-else class="clean-table">
            <thead>
              <tr>
                <th>端口</th>
                <th>进程名</th>
                <th>PID</th>
                <th>监听地址</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="p in ports" :key="`${p.pid}-${p.port}`">
                <td class="mono"><strong>:{{ p.port }}</strong></td>
                <td>{{ p.command }}</td>
                <td class="mono muted-cell">{{ p.pid }}</td>
                <td class="mono muted-cell">{{ p.address }}</td>
                <td>
                  <button
                    class="btn btn-sm"
                    type="button"
                    @click="requestConfirm({ title: `终止进程 ${p.command} (PID ${p.pid})？`, message: `将释放端口 :${p.port} 并结束对应本地开发进程。`, confirmLabel: '确认终止', danger: true, onConfirm: () => handleKillPid(p.pid) })"
                  >
                    释放端口
                  </button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <section v-else-if="activeTab === 'skills-hub'" class="content">
        <div class="card">
          <div class="card-header">
            <div>
              <div class="card-title">精选 Skills 与 Token 预算监控</div>
              <div class="card-meta">
                常驻上下文估算：<strong>{{ skillBudget.alwaysOn }} Tokens</strong>（建议 ≤ 900） · 峰值触发：{{ skillBudget.peakTrigger }} Tokens
              </div>
            </div>
            <div class="header-actions">
              <button class="btn btn-sm" :class="{ 'btn-primary': skillGlobalScope }" type="button" @click="skillGlobalScope = true">全局安装（零侵入）</button>
              <button class="btn btn-sm" :class="{ 'btn-primary': !skillGlobalScope }" type="button" @click="skillGlobalScope = false">安装到项目影子目录</button>
              <button class="btn btn-sm" type="button" @click="refreshInstalledSkills">刷新已装</button>
            </div>
          </div>
        </div>

        <div class="hub-grid">
          <div v-for="skill in CURATED_SKILLS" :key="skill.id" class="card" style="margin-bottom: 0">
            <div class="card-header">
              <div>
                <div class="card-title">{{ skill.name }}</div>
                <div class="card-meta mono">{{ skill.source }}</div>
              </div>
              <span class="pill" :class="findInstalledSkill(skill.id, skill.skillFlag) ? 'pill-green' : 'pill-muted'">
                {{ findInstalledSkill(skill.id, skill.skillFlag) ? '已安装' : skill.trustBadge }}
              </span>
            </div>
            <p class="desc" style="margin: 6px 0 12px">{{ skill.description }}</p>
            <div class="header-actions" style="justify-content: space-between">
              <span class="card-meta">{{ skill.author }} · 占用 {{ skill.tokenFootprint }}</span>
              <button
                class="btn btn-sm"
                :class="findInstalledSkill(skill.id, skill.skillFlag) ? '' : 'btn-primary'"
                type="button"
                :disabled="installingSkillId === skill.id"
                @click="handleInstallSkill(skill)"
              >
                {{ installingSkillId === skill.id ? '安装中...' : findInstalledSkill(skill.id, skill.skillFlag) ? '重新安装' : '一键安装' }}
              </button>
            </div>
          </div>
        </div>

        <div class="card" style="margin-top: 14px">
          <div class="card-header">
            <div class="card-title">本机已安装 Skills ({{ installedSkills.length }})</div>
          </div>
          <div v-if="installedSkills.length === 0" class="empty-hint">暂未检测到已安装的 Skills，可从上方白名单一键安装</div>
          <div v-for="s in installedSkills" :key="s.name" class="todo-row">
            <div style="flex: 1; min-width: 0">
              <div class="todo-title-line">
                <strong>{{ s.name }}</strong>
                <span class="pill pill-green">常驻 ~{{ s.alwaysOnTokens }}t</span>
                <span class="pill pill-muted">触发 ~{{ s.triggerTokens }}t</span>
              </div>
            </div>
          </div>
        </div>
      </section>

      <section v-else-if="activeTab === 'git-safety'" class="content">
        <div class="card">
          <div class="card-header">
            <div>
              <div class="card-title">零侵入 Git 改前安全快照（refs/quiteer-snapshots/*）</div>
              <div class="card-meta">在 AI 批量改代码前一键存盘，不产生多余 commit、不污染 git status 与分支历史。</div>
            </div>
            <button class="btn btn-sm" type="button" @click="refreshGitSafety">刷新快照与 Worktree</button>
          </div>
          <div class="header-actions" style="gap: 8px; flex-wrap: wrap">
            <input v-model="snapshotLabel" aria-label="快照标签" name="snapshotLabel" class="project-input" style="max-width: 280px" placeholder="快照标签（如 before-refactor）" />
            <button class="btn btn-primary btn-sm" type="button" :disabled="!projectRoot.trim()" @click="handleCreateSnapshot">
              立即打安全快照
            </button>
          </div>
        </div>

        <div class="split-workbench">
          <div class="card">
            <div class="card-header">
              <div class="card-title">历史安全快照 ({{ snapshots.length }})</div>
            </div>
            <div v-if="snapshots.length === 0" class="empty-hint">
              {{ projectRoot.trim() ? '当前仓库暂无安全快照，点击上方「立即打安全快照」创建' : '请先在顶部选择本地 Git 仓库目录' }}
            </div>
            <div v-for="snap in snapshots" :key="snap.refName" class="todo-row">
              <div style="flex: 1; min-width: 0">
                <div class="todo-title-line">
                  <span class="pill pill-green mono">{{ snap.sha.slice(0, 8) }}</span>
                  <strong>{{ snap.label }}</strong>
                </div>
                <div class="todo-rich-body mono">{{ snap.refName }}</div>
              </div>
              <button
                class="btn btn-sm"
                type="button"
                @click="copyText('snap-' + snap.sha, `git checkout ${snap.sha} -- .`, '回滚命令')"
              >
                复制回滚命令
              </button>
            </div>
          </div>

          <div class="card">
            <div class="card-header">
              <div class="card-title">多分支 Git Worktree ({{ worktrees.length }})</div>
            </div>
            <div v-if="worktrees.length === 0" class="empty-hint">
              {{ projectRoot.trim() ? '未检测到额外 Worktree，或当前目录非 Git 仓库' : '请先在顶部选择本地 Git 仓库目录' }}
            </div>
            <div v-for="wt in worktrees" :key="wt.path" class="todo-row">
              <div style="flex: 1; min-width: 0">
                <div class="todo-title-line">
                  <span class="pill pill-green">{{ wt.branch || 'detached' }}</span>
                  <strong class="mono">{{ wt.path }}</strong>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      <section v-else-if="activeTab === 'setup'" class="content">
        <div class="steps-bar">
          <span class="step-item"><span class="step-num">1</span>顶部填入项目路径</span>
          <span class="step-sep">→</span>
          <span class="step-item"><span class="step-num">2</span>选择本机已装的 AI 工具</span>
          <span class="step-sep">→</span>
          <span class="step-item"><span class="step-num">3</span>一键自动写入（自动留 .bak 备份）</span>
        </div>

        <div class="agent-tabs">
          <button
            v-for="guide in agentGuides"
            :key="guide.id"
            class="agent-tab"
            :class="{ active: activeAgent === guide.id }"
            @click="activeAgent = guide.id"
          >
            <span>{{ guide.name }}</span>
            <span v-if="installedAgents[guide.id]" class="tab-tag tab-detected">已安装</span>
            <span v-else class="tab-tag">{{ guide.tag }}</span>
          </button>
        </div>

        <div class="card">
          <div class="card-header">
            <div>
              <div class="card-title">集成能力开关（默认全部开启，按需自由关闭）</div>
              <div class="card-meta">关闭任意项后，下方生成的 4 端 MCP / Skill 配置会实时同步更新。</div>
            </div>
            <div class="header-actions">
              <span class="pill pill-green">{{ enabledIntegrationCount }} / {{ INTEGRATION_SWITCHES.length }} 已开启</span>
              <button class="btn btn-sm" type="button" @click="enableAllIntegrations">全部开启</button>
            </div>
          </div>
          <div class="switch-grid">
            <div v-for="item in INTEGRATION_SWITCHES" :key="item.key" class="switch-card">
              <div class="switch-info">
                <div class="switch-title-row">
                  <strong>{{ item.label }}</strong>
                  <span class="pill" :class="integrationToggles[item.key] ? 'pill-green' : 'pill-muted'">{{ item.tag }}</span>
                  <span
                    v-if="!['includeChromeDevTools', 'includeModernWebGuidance', 'includeWindowsMcp', 'includeMacPeekaboo'].includes(item.key)"
                    class="pill pill-green"
                  >随包内置</span>
                  <span
                    v-else-if="item.key === 'includeWindowsMcp'"
                    class="pill"
                    :class="runtimePrereqs.uvx ? 'pill-green' : 'pill-muted'"
                  >{{ runtimePrereqs.uvx ? 'uvx 就绪' : '缺 uvx (需装 uv)' }}</span>
                  <span
                    v-else
                    class="pill"
                    :class="runtimePrereqs.npx ? 'pill-green' : 'pill-muted'"
                  >{{ runtimePrereqs.npx ? 'npx 就绪' : '缺 npx' }}</span>
                </div>
                <div class="switch-desc">{{ item.desc }}</div>
              </div>
              <button
                class="toggle-switch"
                :class="{ on: integrationToggles[item.key] }"
                type="button"
                role="switch"
                :aria-label="item.label"
                :aria-checked="integrationToggles[item.key]"
                @click="toggleIntegration(item.key)"
              >
                <span class="toggle-knob" />
              </button>
            </div>
          </div>
        </div>

        <div class="tip-banner tip-sage">
          <div class="tip-title">Tip · {{ currentAgentGuide.tipTitle }}</div>
          <div class="tip-body">{{ currentAgentGuide.tipBody }}</div>
        </div>

        <div v-for="block in currentAgentGuide.blocks" :key="block.key" class="card">
          <div class="card-header">
            <div>
              <div class="card-title-row">
                <span class="card-title">{{ block.title }}</span>
                <span class="format-badge">{{ block.format }}</span>
              </div>
              <div class="card-meta">{{ block.description }}</div>
            </div>
            <div class="header-actions">
              <button
                class="path-pill mono"
                title="点击复制目标文件路径"
                @click="copyText(block.key + '-path', block.targetPath, block.targetPath)"
              >
                {{ block.targetPath }}
              </button>
              <button
                v-if="block.format !== 'CLI'"
                class="btn btn-primary"
                title="自动写入到目标配置文件，写入前先备份旧文件"
                @click="handleWriteConfig(block.targetPath, block.content)"
              >
                自动写入
              </button>
              <button
                class="btn btn-soft"
                @click="copyText(block.key, block.content, `${currentAgentGuide.name} ${block.format} 配置`)"
              >
                {{ copiedKey === block.key ? '已复制 ✓' : '复制' }}
              </button>
            </div>
          </div>
          <pre class="code-box">{{ block.content }}</pre>
        </div>
      </section>

      <section v-else class="content">
        <div class="card">
          <div class="card-header">
            <span class="card-title">{{ activeModule.name }}</span>
            <span class="pill pill-muted">{{ activeModule.badge }}</span>
          </div>
          <p class="desc">{{ activeModule.description }}</p>
        </div>
      </section>
    </main>

    <div class="toast-region" role="status" aria-live="polite">
      <transition name="toast-fade">
        <div v-if="toastMessage" class="toast">{{ toastMessage }}</div>
      </transition>
    </div>

    <Teleport to="body">
      <ModalLayer v-if="trayHintOpen" class="todo-modal-mask" role="alertdialog" aria-labelledby="tray-title" @dismiss="trayHintOpen = false">
        <div class="card">
          <h3 id="tray-title">将主窗口收进系统托盘？</h3>
          <p>应用和已启动的后台服务会继续运行。打开托盘图标菜单，选「打开主工作台」即可返回，选「退出 Quiteer Loom」可完全退出。</p>
          <div class="header-actions">
            <button class="btn" type="button" autofocus @click="trayHintOpen = false">留在工作台</button>
            <button class="btn btn-primary" type="button" @click="confirmHideMain">收进托盘</button>
          </div>
        </div>
      </ModalLayer>
      <ModalLayer v-if="directoryPicker" class="todo-modal-mask" aria-labelledby="directory-title" @dismiss="directoryPicker = null">
        <form class="card" novalidate @submit.prevent="confirmDirectory">
          <h3 id="directory-title">选择工作区目录</h3>
          <label>完整目录路径
            <input v-model="directoryPicker.path" class="project-input" autofocus placeholder="输入或粘贴绝对路径" />
          </label>
          <button class="btn btn-sm" type="button" :disabled="directoryPicker.busy" @click="browseDirectory">浏览目录…</button>
          <p v-if="directoryPicker.error" role="alert">{{ directoryPicker.error }}</p>
          <div class="header-actions">
            <button class="btn" type="button" @click="directoryPicker = null">取消</button>
            <button class="btn btn-primary" type="submit" :disabled="directoryPicker.busy || !directoryPicker.path">选择此目录</button>
          </div>
        </form>
      </ModalLayer>
      <ModalLayer v-if="confirmDialog.open" class="todo-modal-mask" role="alertdialog" aria-labelledby="confirm-title" aria-describedby="confirm-body" @dismiss="confirmDialog.open = false">
        <div class="confirm-dialog">
          <div id="confirm-title" class="confirm-title">{{ confirmDialog.title }}</div>
          <div id="confirm-body" class="confirm-body">{{ confirmDialog.message }}</div>
          <div class="confirm-actions">
            <button class="btn btn-sm" type="button" autofocus @click="confirmDialog.open = false">取消</button>
            <button
              class="btn btn-sm"
              :class="confirmDialog.danger ? 'btn-danger' : 'btn-primary'"
              type="button"
              @click="acceptConfirmDialog"
            >
              {{ confirmDialog.confirmLabel }}
            </button>
          </div>
        </div>
      </ModalLayer>
    </Teleport>
</div>
</template>

<style scoped>
.shadow-subnav { justify-content: flex-start; overflow-x: auto; }
.engine-output { max-height: 20rem; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; }
</style>

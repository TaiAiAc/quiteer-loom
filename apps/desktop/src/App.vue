<script setup lang="ts">
import { pluginPaletteCommands } from './modules/pluginPaletteCommands';
import type { DaemonHealthResult, GetDiagnosticsResult, TelemetrySnapshot } from '@shadow/protocol';
import { usePluginMarketplace } from './composables/usePluginMarketplace';
import { watchDisabledPlugin } from './composables/useShadowBridge';
import { useRoleOnboarding } from './composables/useRoleOnboarding';
import { type RolePreset, baseTabs, metaFor } from './modules/pluginCatalogMeta';
import SourceLibraryPage from './components/SourceLibraryPage.vue';
import { sourcePages } from './modules/source-pages';
import { SAlert, SIcon, SPopover, SButton, SCard, SClipboard, SConfigProvider, SDialog, SEmpty, SInput, SLabel, SList, SListItem, SScrollArea, SSegment, SSelect, SSeparator, SSwitch, STable, STag, toast, type TableColumn } from '@vean/ui';
import { computed, defineAsyncComponent, nextTick, onMounted, onUnmounted, ref, watch, type Ref } from 'vue';
import {
  createSafetySnapshot,
  detectInstalledAgents,
  configureDeepSeek,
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
  openWorkspaceSourceLink,
  saveWorkspaceSource,
  removeWorkspaceSource,
  type WorkspaceSourceItem,
  pickWorkspaceDirectory,
  loadWorkspacesRegistry,
  saveWorkspacesRegistry,
  type RegisteredWorkspace,
  getFeishuSessionStatus,
  manageFeishuCli,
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
  dbSyncTodos,
  type RuntimePrereqs,
  type StartupSelfCheckResult,
  type WorkspaceTodoItem,
  type TodoAttachmentItem,
} from './composables/useShadowBridge';
import { buildAgentAdapterGuides, computeDisabledCapabilities, DEFAULT_AGENT_BUNDLE_OPTIONS, selectExternalMcp, type AgentAdapterId } from './modules/agent-adapters';
import { DESKTOP_MODULES } from './modules/registry';
import { CURATED_SKILLS, type CuratedSkillEntry } from './modules/skills-catalog';
import FeishuTasksCard from './components/FeishuTasksCard.vue';
import FeishuConnection, { type FeishuAction } from './components/FeishuConnection.vue';
import OperationHistory from './components/OperationHistory.vue';
import ConfirmActionDialog, { type ConfirmationRequest } from './components/ConfirmActionDialog.vue';
import { defaultDesktopTheme, storedDesktopTheme, themeKey } from './desktop-theme';
import { useAutoHarness } from './composables/useAutoHarness';
import DesktopThemeControls from './components/DesktopThemeControls.vue';
import DesktopUpdater from './components/DesktopUpdater.vue';
import DesktopPageHeader from './components/DesktopPageHeader.vue';
import DesktopShell from './components/DesktopShell.vue';
import OnboardingModal from './components/OnboardingModal.vue';
import DesktopSettings from './components/DesktopSettings.vue';
import type { PaletteCommand } from './components/CommandPalette.vue';
import DesktopMetrics from './components/DesktopMetrics.vue';
import DesktopDiagnostics from './components/DesktopDiagnostics.vue';
import { pluginIcon } from './components/plugins/pluginIcons';
import { formatBytes } from './modules/pluginMarketplace';
import CockpitPanel from './components/CockpitPanel.vue';
import { canCreateGitSnapshot, normalizeWorkspacePath } from './modules/snapshot-availability';
import WorkspaceOverview from './components/WorkspaceOverview.vue';
import { formatTokens } from './modules/telemetry-display';
import type { TodoSubmission } from './components/TodoComposerModal.vue';
import WorkspaceTodoList, { type TodoViewMode } from './components/WorkspaceTodoList.vue';

const urlParams = new URLSearchParams(window.location.search);
const PluginMarketplace = defineAsyncComponent(() => import('./components/plugins/PluginMarketplace.vue'));
const TodoComposerModal = defineAsyncComponent(() => import('./components/TodoComposerModal.vue'));
const startup = defineProps<{ hadPreferences: boolean }>();
const activeTab = ref('overview');
const desktopVersion = 'v0.4.0';
const activeAgent = ref<AgentAdapterId>('claude-code');
const rawSavedProject = localStorage.getItem('quiteer_last_project') || '';
const sanitizedSavedProject = rawSavedProject === '/path/to/your-vue-desktop-app' ? '' : rawSavedProject;
if (rawSavedProject === '/path/to/your-vue-desktop-app') {
  localStorage.removeItem('quiteer_last_project');
}
const projectRoot = ref(urlParams.get('project') || sanitizedSavedProject);
const notificationsEnabled = ref(localStorage.getItem('quiteer_notify') !== '0');
const shortcutsEnabled = ref(true);
const feishuView = ref('tables');
const aiView = ref('clients');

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
const marketplace = usePluginMarketplace(() => projectRoot.value);
const marketplacePages = new Set(['sources-feishu','sources-lanhu']);
const detailId = ref('');
const enabledPlugins = computed(() => marketplace.plugins.value.filter(p => p.enabled));
const enabled = (id: string) => enabledPlugins.value.some(p => p.id === id);
const frontendDiagnosticsEnabled = computed(() => enabled('frontend-diagnostics'));
const visibleSourcePages = computed(() => sourcePages.filter(page => !marketplacePages.has(page.id)
  || marketplace.workspaceTabs.value.some(tab => tab.id === page.id)));
const activePlugin = computed(() => marketplace.plugins.value.find(p =>
  (metaFor(p.id)?.page ?? (p.navSlot && 'plugin/' + p.navSlot.route)) === activeTab.value || (activeTab.value === 'skills-hub' && p.id === 'ai-harness')));
const gitSafetyEnabled = computed(() => marketplace.plugins.value.some(plugin => plugin.id === 'git-safety' && plugin.enabled && plugin.status !== 'circuit_open' && !plugin.conflictNotice));
const portRadarEnabled = computed(() => !projectRoot.value.trim() ||
  marketplace.plugins.value.some(plugin => plugin.id === 'port-radar' && plugin.enabled && plugin.status !== 'circuit_open' && !plugin.conflictNotice));
const snapshotReady = computed(() => canCreateGitSnapshot(
  projectRoot.value, health.value?.projectRoot, gitSafetyEnabled.value, loading.value,
));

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
watch(projectRoot, () => {
  observingDaemon = false;
  lintError.value = '';
  scanning.value = false;
  worktrees.value = [];
  snapshots.value = [];
  fileLocks.value = [];
  branchOverlaps.value = [];
  overlapWarnings.value = [];
  ports.value = [];
  void refreshGitSafety();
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
const INTEGRATION_SWITCHES: Array<{ key: keyof typeof DEFAULT_AGENT_BUNDLE_OPTIONS; label: string; desc: string; tag: string }> = [
  { key: 'enableDiagnostics', label: '影子实时诊断', desc: 'oxlint 快通道 + TS 7.1 / vue-tsc 热通道', tag: '核心' },
  { key: 'enableRepoMap', label: 'Rust 读目录与骨架', desc: 'shadow-check map / skim 低 Token 读代码', tag: 'Rust' },
  { key: 'enableIpcAndImpact', label: 'IPC 桥与影响面分析', desc: '静态校验 Electron / Tauri 调用与反向引用', tag: '静态' },
  { key: 'enableWorkspaceTodos', label: '工作区待办队列', desc: '人类待办富文本/贴图 + 0 报错被动提醒', tag: '协作' },
  { key: 'enableGitSnapshots', label: '零侵入 Git 快照', desc: 'refs/quiteer-snapshots/* 无污染安全回滚点', tag: '安全' },
  { key: 'enablePluginsHub', label: '插件', desc: '飞书表格 / MasterGo 等外部插件', tag: '扩展' },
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
const isWindows = /Windows/i.test(navigator.userAgent);
const isMac = /Macintosh/i.test(navigator.userAgent);
const nativeMcpAvailable = isWindows || isMac;
const integrationToggles = ref<typeof DEFAULT_AGENT_BUNDLE_OPTIONS>({
  ...DEFAULT_AGENT_BUNDLE_OPTIONS,
  includeWindowsMcp: isWindows,
  includeMacPeekaboo: isMac,
});
const visibleIntegrationSwitches = INTEGRATION_SWITCHES
  .filter(item => item.key !== (isMac ? 'includeWindowsMcp' : 'includeMacPeekaboo'))
  .map(item => item.key === 'includeWindowsMcp' && !nativeMcpAvailable
    ? { ...item, label: '桌面原生操控 MCP', desc: '支持 Windows 与 macOS。', tag: '平台', unavailable: true }
    : { ...item, unavailable: false });
const disabledCapabilities = computed(() => computeDisabledCapabilities(integrationToggles.value).join(','));
const dshExternalMcp = computed(() => Object.keys(selectExternalMcp({
  ...integrationToggles.value,
  includeWindowsMcp: isWindows && integrationToggles.value.includeWindowsMcp,
  includeMacPeekaboo: isMac && integrationToggles.value.includeMacPeekaboo,
  externalMcp: runtimePrereqs.value.externalMcp,
})).join(','));
const dshCommand = ref('');
const dshError = ref('');
const dshBusy = ref(false);
watch([projectRoot, disabledCapabilities, dshExternalMcp], () => { dshCommand.value = ''; dshError.value = ''; });
async function generateDshSetup() {
  const project = projectRoot.value.trim();
  const disabled = disabledCapabilities.value;
  const externalMcp = dshExternalMcp.value;
  if (!project || dshBusy.value) return;
  dshBusy.value = true;
  dshCommand.value = '';
  dshError.value = '';
  try {
    const command = await configureDeepSeek(project, disabled, externalMcp);
    if (project === projectRoot.value.trim() && disabled === disabledCapabilities.value && externalMcp === dshExternalMcp.value) {
      dshCommand.value = command;
    }
  } catch (error) {
    if (project === projectRoot.value.trim() && disabled === disabledCapabilities.value && externalMcp === dshExternalMcp.value) {
      dshError.value = String(error);
    }
  } finally { dshBusy.value = false; }
}
const enabledIntegrationCount = computed(
  () => visibleIntegrationSwitches.filter(s => !s.unavailable && integrationToggles.value[s.key]).length,
);
function toggleIntegration(key: keyof typeof DEFAULT_AGENT_BUNDLE_OPTIONS): void {
  integrationToggles.value[key] = !integrationToggles.value[key];
}
function enableAllIntegrations(): void {
  for (const item of visibleIntegrationSwitches) {
    if (!item.unavailable) integrationToggles.value[item.key] = true;
  }
  showToast('已开启当前工具的全部集成能力');
}
const autoHarness = useAutoHarness(projectRoot, disabledCapabilities, computed(() => enabledPlugins.value.some(p => p.id === 'ai-harness' && p.status !== 'circuit_open')));
const agentGuides = computed(() =>
  buildAgentAdapterGuides(projectRoot.value, {
    ...integrationToggles.value,
    externalMcp: runtimePrereqs.value.externalMcp,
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
const clientGuides = computed(() => (['codex', 'claude-code', 'cursor', 'antigravity'] as const)
  .flatMap(id => agentGuides.value.filter(guide => guide.id === id)));

async function showClientConfig(id: AgentAdapterId) {
  activeAgent.value = id;
  aiView.value = 'mcp';
  await nextTick();
  document.getElementById('client-configuration')?.focus();
}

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
    showToast('请点击顶部「选择仓库」，选择一个存在的本地目录');
    return;
  }
  localStorage.setItem('quiteer_last_project', targetRoot);
  observingDaemon = true;
  lintError.value = '';
  loading.value = true;
  errorMsg.value = null;
  try {
    await startManagedDaemon(targetRoot);
    if (targetRoot === projectRoot.value && !marketplace.result.value) void marketplace.refresh();
    const [h, d, pf, tel] = await Promise.all([
      measureDaemonHealth(targetRoot),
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
      showToast(h.engines.lint.status === 'disabled' && h.engines.typecheck.status === 'disabled'
        ? '守护进程已就绪' : '守护进程已就绪并同步诊断');
    }
  } catch (err) {
    if (targetRoot !== projectRoot.value) return;
    health.value = null;
    diagResult.value = null;
    folderHealthMap.value = { ...folderHealthMap.value, [targetRoot]: null };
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
    const stopped = await Promise.allSettled(targets.map(f => stopManagedDaemon(f)));
    const failures = stopped.flatMap((result, i) => result.status === 'rejected' ? [targets[i] + '：' + String(result.reason)] : []);
    if (failures.length) {
      observingDaemon = true;
      throw new Error('部分守护进程停止失败：' + failures.join('、'));
    }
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
  if (!frontendDiagnosticsEnabled.value || !health.value || scanning.value || loading.value) return;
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

const portFilterMode = ref<'dev' | 'all'>('all');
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
        p.address.toLowerCase().includes(q) ||
        String(p.pid).includes(q)
      );
    });
});

const portsRead = ref(false);
async function refreshPorts(): Promise<void> {
  if (!portRadarEnabled.value) return;
  const project = projectRoot.value.trim();
  try {
    const result = await scanListeningPorts(project || undefined);
    if (project === projectRoot.value.trim() && portRadarEnabled.value) {
      ports.value = result;
      portsRead.value = true;
    }
  } catch (err) {
    showToast(err instanceof Error ? err.message : String(err));
  }
}

watch([projectRoot, () => enabled('port-radar')], ([root, on]) => {
  portsRead.value = false;
  if (root && on && isTauriRuntime()) void refreshPorts();
});
watch(() => enabled('quiteer-plugin-feishu-tables'), async on => {
  if (on && isTauriRuntime()) feishuSession.value = await getFeishuSessionStatus();
});
async function handleKillPid(pid: number, project: string): Promise<void> {
  if (project !== projectRoot.value.trim() || !portRadarEnabled.value) return;
  try {
    await killProcessByPid(pid, project || undefined);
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
- 查询项目链接：每次相关提问或追问都调用 pull_source 或 shadow-check pull，引用当次结果。蓝湖普通提问读取快照，只有用户明确说拉取时才联网。拉取失败时说明原因，历史包仅供人工查档。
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
      gitSafetyEnabled.value ? listSafetySnapshots(project) : Promise.resolve([]),
    ]);
    if (project !== projectRoot.value.trim()) return;
    worktrees.value = wt;
    snapshots.value = gitSafetyEnabled.value ? snaps : [];
  } catch (err) {
    if (project !== projectRoot.value.trim()) return;
    worktrees.value = [];
    snapshots.value = [];
    if (/not a git repository/i.test(String(err))) return;
    showToast(err instanceof Error ? err.message : String(err));
  }
}

async function handleCreateSnapshot(): Promise<void> {
  if (!snapshotReady.value) {
    showToast('连接当前工作区的守护进程并启用 Git 安全后才能创建快照。');
    return;
  }
  const project = projectRoot.value.trim();
  try {
    const snap = await createSafetySnapshot(project, snapshotLabel.value || 'snapshot');
    if (project !== projectRoot.value.trim()) return;
    showToast(`快照已创建 (${snap.sha})` + (snap.untrackedOmitted ? '。未跟踪文件未备份。' : ''));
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
const todoPriority = ref<'all' | 'high' | 'normal'>('all');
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
    return okSt && okQ && (todoPriority.value === 'all' || t.priority === todoPriority.value);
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
const overlapWarnings = ref<string[]>([]);
async function refreshShieldState(): Promise<void> {
  const project = projectRoot.value;
  if (!project || !gitSafetyEnabled.value) return;
  const [locks, overlaps] = await Promise.all([
    queryFileLocks(project),
    queryBranchOverlaps(project),
  ]);
  if (project !== projectRoot.value || !gitSafetyEnabled.value) return;
  fileLocks.value = locks;
  branchOverlaps.value = overlaps.files;
  overlapWarnings.value = overlaps.warnings;
}
function handleForceUnlock(file?: string, all = false): void {
  const project = projectRoot.value;
  if (!gitSafetyEnabled.value) return;
  requestConfirm({
    title: all ? '释放全部活跃文件锁？' : `强制解锁 ${file}？`,
    message: '解锁后其他并行 AI 会话可立即修改对应文件，请确认原会话已结束写入。',
    confirmLabel: all ? '全部解锁' : '确认解锁',
    danger: true,
    onConfirm: async () => {
      if (project !== projectRoot.value || !gitSafetyEnabled.value) return;
      await unlockFileLock(project, file, all);
      await refreshShieldState();
      showToast(all ? '已释放全部活跃文件锁' : `已强制解锁 ${file}`);
    },
  });
}
const feishuAction = ref<FeishuAction | null>(null);
const feishuProgress = ref<FeishuProgress | null>(null);
const feishuError = ref('');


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

function handleInstallFeishuCli(): void {
  requestConfirm({
    title: '安装飞书 CLI？', message: '将官方飞书 CLI 安装到本机，之后可在这里卸载。', confirmLabel: '安装',
    onConfirm: () => runFeishuAction('install', async () => {
      await manageFeishuCli({ action: 'install' });
      showToast('飞书 CLI 已就绪');
    }),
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
const activeWorkspace = computed(() =>
  workspaces.value.find((w) => workspaceFolders(w).includes(projectRoot.value.trim())),
);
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
  workspaces.value = workspaces.value.map(item => item.path === ws.path ? { ...item, name: nextName } : item);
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

async function storeSource(ws: RegisteredWorkspace, item: WorkspaceSourceItem, previousAlias?: string): Promise<void> {
  const saved = await saveWorkspaceSource(ws.path, item, previousAlias);
  const owner = workspaces.value.find(workspace => workspace.path === ws.path);
  if (!owner) return;
  if (saved) { owner.sources = saved; return; }
  const index = owner.sources.findIndex(source => source.alias === (previousAlias ?? item.alias));
  if (index < 0) owner.sources.unshift(item);
  else owner.sources[index] = item;
  await persistWorkspaces();
}

async function deleteSource(ws: RegisteredWorkspace, alias: string): Promise<void> {
  await removeWorkspaceSource(ws.path, alias);
  const owner = workspaces.value.find(workspace => workspace.path === ws.path);
  if (!owner) return;
  owner.sources = owner.sources.filter(source => source.alias !== alias);
  if (!isTauriRuntime()) await persistWorkspaces();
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

const sourcePage = computed(() => visibleSourcePages.value.find(page => page.id === activeTab.value));
const pageDetails: Record<string, { title: string; description: string }> = {
  ...Object.fromEntries(sourcePages.map(page => [page.id, { title: page.label, description: page.description }])),
  cockpit: { title: '托管驾驶舱', description: 'Agent 调用、诊断趋势和跨会话文件锁' },
  toolchain: { title: '项目诊断', description: '守护进程与当前仓库的诊断结果' },
  workspaces: { title: '工作区配置', description: '按项目组织仓库与主要目录' },
  runtime: { title: '运行时监控', description: '查询插件运行状态与 AI 工具调用' },
  history: { title: '操作记录', description: '查看本机操作，导出记录或恢复历史数据' },
  todos: { title: '工作区待办', description: '任务、截图与处理进度' },
  'plugins-hub': { title: '插件', description: '发现插件、体检依赖并查看运行状态' },
  'port-radar': { title: '端口与进程', description: '查看本机监听端口和占用端口的进程' },
  'skills-hub': { title: '精选 Skills', description: '管理技能安装范围与上下文占用' },
  'git-safety': { title: 'Git 安全', description: '创建并查看当前仓库的安全快照' },
  setup: { title: '接入 AI 工具', description: '选择集成能力，写入时会备份原配置' },
  settings: { title: '设置', description: '外观、通知与本机存储' },
};
const settingsPages = [
  { id: 'settings', label: '通用设置' },
  { id: 'workspaces', label: '工作区' },
  { id: 'git-safety', label: 'Git 安全' },
  { id: 'skills-hub', label: 'Skills' },
  { id: 'sources-api', label: '接口文档' },
  { id: 'sources-other', label: '其他资料源' },
];
const navigationGroups = [
  [{ id: 'overview', label: '概览' }, { id: 'cockpit', label: '驾驶舱' }, { id: 'todos', label: '待办队列' }],
  [{ id: 'runtime', label: '运行时监控' }, { id: 'history', label: '操作记录' }],
  settingsPages,
];
const hasCockpit = computed(() => enabledPlugins.value.some(p => {
  const group = p.category;
  return group === 'dev-diagnostics' || group === 'dev-ops' || p.id === 'ai-harness';
}));
function availableSection(id: string) {
  if (id === 'cockpit') return hasCockpit.value;
  if (id === 'skills-hub') return enabled('ai-harness');
  if (id === 'git-safety') return enabled('git-safety');
  return true;
}
const secondaryNavigation = computed(() => navigationGroups.find(group => group.some(item => item.id === activeTab.value))
  ?.filter(item => availableSection(item.id)));
const activeSlot = computed(() => activePlugin.value?.enabled && activePlugin.value.navSlot &&
  activeTab.value === 'plugin/' + activePlugin.value.navSlot.route ? activePlugin.value : undefined);
const destinations = computed(() => [...baseTabs, { id: 'history', label: '操作记录' }]);
const activeNav = computed(() => secondaryNavigation.value?.[0].id ?? activeTab.value);
const currentWorktree = computed(() => worktrees.value.find(tree => normalizeWorkspacePath(tree.path) === normalizeWorkspacePath(projectRoot.value)));
const runtimeSnapshot = computed(() => marketplace.result.value?.source === 'ipc' ? marketplace.result.value.snapshot : undefined);
const syncedTools = computed(() => autoHarness.report.value?.enabled && !autoHarness.report.value.errors.length ? autoHarness.report.value.agents : []);
const daemonLatency = ref<number | null>(null);

const paletteCommands = computed<PaletteCommand[]>(() => [
  { id: 'new-todo', group: '快捷操作', label: '新建工作区待办', icon: 'lucide:plus' },
  { id: 'doctor', group: '快捷操作', label: '一键体检全部插件', icon: 'lucide:shield-check' },
  { id: 'theme', group: '快捷操作', label: '切换主题', icon: 'lucide:sun' },
  { id: 'presets', group: '快捷操作', label: '切换岗位预设', icon: 'lucide:layers' },
  ...(snapshotReady.value ? [{
    id: 'snapshot', group: '快捷操作' as const, label: '创建 Git 快照', icon: 'lucide:git-branch', keywords: '创建快照',
  }] : []),
  ...pluginPaletteCommands(marketplace.plugins.value),
]);

function showPlugin(id: string) {
  switchTab('plugins-hub');
  detailId.value = id;
}

async function executePaletteCommand(id: string) {
  if (id.startsWith('disable:')) {
    const result = await marketplace.run({ action: 'set-enabled', pluginId: id.slice(8), enabled: false });
    if (!result || result.warning) showToast(marketplace.error.value || '插件状态更新失败');
    return;
  }
  if (id.startsWith('detail:')) return showPlugin(id.slice(7));
  switch (id) {
    case 'presets': return switchTab('plugins-hub');
    case 'diagnose': switchTab('toolchain'); return runLintNow();
    case 'snapshot': return handleCreateSnapshot();
    case 'new-todo': switchTab('todos'); openCreateTodoModal(); return;
    case 'doctor': {
      const result = await marketplace.run({ action: 'doctor' });
      showToast(result?.warning || marketplace.error.value || (result ? '插件体检已完成' : '插件正在处理其他操作'));
      return;
    }
  }
}

function switchTab(id: string): void {
  if (id !== 'overview' && !Object.hasOwn(pageDetails, id) && !marketplace.workspaceTabs.value.some(tab => tab.id === id)) return;
  detailId.value = '';
  const owner = marketplace.plugins.value.find(p => metaFor(p.id)?.page === id);
  if (!availableSection(id) || (owner && !owner.enabled)) id = 'overview';
  activeTab.value = id;
  if (owner?.status === 'circuit_open') return;
  if (id === 'todos') void refreshTodos();
  if (id === 'cockpit') void refreshShieldState();
  if (id === 'workspaces') void initWorkspaces().then(() => refreshWorkspaceFoldersHealth(selectedWorkspace.value));
  if (id === 'port-radar') void refreshPorts();
  if (id === 'skills-hub') void refreshInstalledSkills();
  if (id === 'setup') void loadRules();
  if (id === 'git-safety' || id === 'overview') void refreshGitSafety();
}

watch(gitSafetyEnabled, enabled => {
  if (!enabled) {
    snapshots.value = [];
    fileLocks.value = [];
    branchOverlaps.value = [];
    overlapWarnings.value = [];
    return;
  }
  if (activeTab.value === 'overview' || activeTab.value === 'git-safety') void refreshGitSafety();
  if (activeTab.value === 'cockpit') void refreshShieldState();
});

watch(portRadarEnabled, enabled => {
  if (!enabled) ports.value = [];
  else if (activeTab.value === 'port-radar') void refreshPorts();
});

function confirmKillPid(port: ListeningPortEntry) {
  const project = projectRoot.value.trim();
  if (!portRadarEnabled.value) return;
  requestConfirm({
    title: `终止进程 ${port.command} (PID ${port.pid})？`,
    message: `将释放端口 :${port.port} 并结束对应进程。`,
    confirmLabel: '确认终止', danger: true, onConfirm: () => handleKillPid(port.pid, project),
  });
}

watchDisabledPlugin(() => activePlugin.value, () => {
  switchTab('overview');
  showToast('插件已禁用，已返回概览');
});
let marketPoll: number;
onMounted(() => { marketPoll = window.setInterval(() => { if (!document.hidden) void marketplace.poll(); }, 5000); });
onUnmounted(() => window.clearInterval(marketPoll));

const startupReady = ref(false);
const presetReady = () => startupReady.value && Boolean(marketplace.result.value) && !marketplace.busy.value;
async function applyRolePreset(preset: RolePreset) {
  const root = projectRoot.value;
  const ok = await marketplace.applyPreset(preset, false);
  if (!ok && root === projectRoot.value) showToast(marketplace.error.value || '部分插件未能启用，可在插件中心重试');
}
const { open: onboardingOpen, completed: onboardingCompleted, pendingPreset, dismiss: dismissOnboarding, select: selectPreset } =
  useRoleOnboarding(() => projectRoot.value, presetReady, applyRolePreset);

function enterWorkspace(preset: RolePreset) {
  selectPreset(preset);
  if (!projectRoot.value) showToast('已保存岗位预设，选择工作区后将自动应用');
  switchTab('overview');
}
function enterMinimalWorkspace() {
  const root = projectRoot.value;
  dismissOnboarding();
  if (root && enabledPlugins.value.length) {
    requestConfirm({
      title: '切换到最小工作台？', message: '将禁用当前工作区已启用的插件。', confirmLabel: '禁用并进入', danger: true,
      onConfirm: async () => {
        if (projectRoot.value !== root || !presetReady()) return;
        await applyRolePreset({ id: 'minimal', label: '最小工作台', plugins: [] });
        if (projectRoot.value === root) switchTab('overview');
      },
    });
  } else switchTab('overview');
}
watch([startupReady, marketplace.result, marketplace.busy], () => {
  if (!startupReady.value || marketplace.busy.value || onboardingCompleted.value || onboardingOpen.value) return;
  if (startup.hadPreferences || workspaces.value.length || enabledPlugins.value.length) onboardingCompleted.value = true;
  else if (marketplace.result.value || marketplace.needsProject.value) onboardingOpen.value = true;
});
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
remember('onboardingCompleted', onboardingCompleted);
remember('pendingRolePreset', pendingPreset);
remember('pinnedPluginTabs', marketplace.pins, Array.isArray);
remember('pluginTabOrder', marketplace.order, Array.isArray);
remember('activeTab', activeTab, value => value === 'overview' || Boolean(pageDetails[value]));
remember('activeAgent', activeAgent, id => agentGuides.value.some(guide => guide.id === id));
remember('selectedWorkspace', selectedWorkspacePath);
remember('todoView', todoView, value => ['table','grid'].includes(value));
remember('todoFilter', todoFilter);
remember('shortcutsEnabled', shortcutsEnabled, value => typeof value === 'boolean');
remember('aiView', aiView, value => ['clients', 'skills', 'mcp'].includes(value));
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
  startupReady.value = true;
  watch(() => enabledPlugins.value.some(p => p.id === 'ai-harness' && p.status !== 'circuit_open'),
    on => { if (on) autoHarness.start(); else autoHarness.stop(); }, { immediate: true });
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
    void refreshGitSafety();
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
    const [h, tel, result] = await Promise.all([measureDaemonHealth(target), queryTelemetry(target), queryDiagnostics(target)]);
    if (target !== projectRoot.value) return;
    health.value = h;
    diagResult.value = result;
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
    if (target === projectRoot.value) { folderHealthMap.value = { ...folderHealthMap.value, [target]: null }; health.value = null; diagResult.value = null; telemetry.value = null; errorMsg.value = String(err); await updateTrayStatus('未连接守护进程'); }
  } finally {
    pollInFlight = false;
  }
}

onUnmounted(() => {
  unlistenTray?.();
  if (pollTimer !== null) window.clearInterval(pollTimer);
});

async function measureDaemonHealth(project: string) {
  const started = performance.now();
  const result = await queryDaemonHealth(project);
  if (project === projectRoot.value) daemonLatency.value = Math.round(performance.now() - started);
  return result;
}

const portMetrics = computed(() => [
  { label: '监听端点', value: ports.value.length },
  { label: '监听进程', value: new Set(ports.value.map(port => port.pid)).size },
  { label: '开发端点', value: ports.value.filter(port => classifyPort(port).kind === 'dev').length },
  { label: '当前筛选', value: filteredPorts.value.length },
]);

function portEndpoint(port: ListeningPortEntry) {
  const host = port.address.endsWith(':' + port.port) ? port.address.slice(0, -String(port.port).length - 1).replace(/^\[|\]$/g, '') : port.address;
  const local = host === '0.0.0.0' || host === '*' ? '127.0.0.1' : host === '::' ? '::1' : host;
  return (local.includes(':') ? '[' + local + ']' : local) + ':' + port.port;
}

async function openPort(port: ListeningPortEntry) {
  try {
    await openWorkspaceSourceLink('http://' + portEndpoint(port));
  } catch (error) { showToast(String(error)); }
}

const portColumns: TableColumn<(typeof filteredPorts.value)[number]>[] = [
  { accessorKey: 'port', header: '端口' },
  { accessorKey: 'command', header: '进程名' },
  { accessorKey: 'pid', header: 'PID' },
  { accessorKey: 'address', header: '监听地址' },
  { accessorKey: 'canTerminate', header: '操作' },
];

</script>

<template>
  <SConfigProvider :key="themeRevision" persist-theme :toast="{ position: 'bottom-right' }">
  <DesktopShell :tabs="baseTabs" :dynamic-tabs="marketplace.sortedTabs.value" :pins="marketplace.pins.value" :empty="(marketplace.needsProject.value || Boolean(marketplace.result.value)) && !enabledPlugins.length" @arrange="marketplace.arrange" :active="activeNav" :destinations="destinations" :version="desktopVersion"
    :shortcuts-enabled="shortcutsEnabled" :commands="paletteCommands" @navigate="switchTab" @execute="executePaletteCommand">
    <template #workspace>
      <SSelect v-if="workspaces.length" :key="activeWorkspace?.name" :model-value="activeWorkspace?.path ?? ''"
        :items="workspaceSelectItems" size="sm" placeholder="选择工作区" :trigger-props="{ 'aria-label': '选择工作区' }"
        @update:model-value="value => value && switchTopbarWorkspace(String(value))" />
      <SButton v-else variant="ghost" size="sm" :disabled="!registryReady && !registryError"
        @click="registryError ? initWorkspaces() : handlePickTopbarDir()">
        {{ registryError ? '重试读取工作区' : registryReady ? '选择工作区' : '读取工作区…' }}
      </SButton>
      <SSelect v-if="activeWorkspace && activeFolderSelectItems.length > 1" :model-value="projectRoot"
        :items="activeFolderSelectItems" size="sm" class="repository-select" :title="projectRoot" placeholder="选择仓库"
        :trigger-props="{ 'aria-label': '选择仓库' }" @update:model-value="value => value && switchTopbarFolder(String(value))" />
      <STag v-if="!isTauriRuntime()" size="sm" variant="soft">浏览器预览</STag>
      <span v-if="currentWorktree" class="loom-branch" :title="projectRoot">
        <SIcon :icon="pluginIcon('lucide:git-branch')" aria-hidden="true" /> {{ currentWorktree.branch || '分离 HEAD' }}
      </span>
    </template>
    <template #actions>
      <SButton v-if="projectRoot" class="loom-sync" size="sm" variant="ghost" :aria-busy="loading" :disabled="loading" @click="connectAndStart">
        <span class="loom-status-dot" :data-active="Boolean(health)" aria-hidden="true" />
        {{ loading ? '连接中' : health ? '已连接' : '连接' }}
      </SButton>
      <DesktopThemeControls />
      <SPopover placement="bottom-end">
        <template #trigger>
          <SButton variant="ghost" size="sm" aria-label="桌面通知" title="桌面通知"><SIcon :icon="pluginIcon('lucide:bell')" /></SButton>
        </template>
        <div class="inline-group">
          <span>系统通知</span>
          <SSwitch :model-value="notificationsEnabled" :control-props="{ 'aria-label': '系统通知' }"
            size="sm" @update:model-value="toggleNotifications" />
        </div>
      </SPopover>
      <DesktopUpdater v-if="isTauriRuntime()" ref="desktopUpdater" />
    </template>
    <template #status>
      <span><i class="loom-status-dot" :data-active="runtimeSnapshot?.isolationProtected === true" aria-hidden="true" />
        {{ runtimeSnapshot?.isolationProtected ? '微内核隔离保护中' : '微内核隔离状态待确认' }}
      </span>
      <span v-if="enabled('ai-harness') && syncedTools.length" class="loom-status-summary">{{ syncedTools.join(' · ') }} 已同步</span>
      <span class="loom-status-spacer" />
      <span>插件影子缓存 {{ runtimeSnapshot?.kpis ? formatBytes(runtimeSnapshot.kpis.cacheBytes) : '—' }}</span>
      <span>Daemon {{ health && daemonLatency !== null ? daemonLatency + ' ms' : '—' }}</span>
      <span>{{ desktopVersion }}</span>
    </template>

    <div v-if="secondaryNavigation" class="loom-section-nav" :class="{ 'loom-section-nav--overview': activeNav === 'overview' }" aria-label="页面视图">
      <SButton v-for="item in secondaryNavigation" :key="item.id" size="sm" variant="ghost"
        :aria-current="activeTab === item.id ? 'page' : undefined" @click="switchTab(item.id)">{{ item.label }}</SButton>
    </div>
    <div v-if="(sourcePage && !marketplacePages.has(sourcePage.id)) || ['cockpit', 'workspaces', 'skills-hub', 'git-safety'].includes(activeTab)" class="loom-legacy-heading">
      <DesktopPageHeader :title="pageDetails[activeTab].title" :description="pageDetails[activeTab].description" />
    </div>
      <SAlert v-if="registryError" title="工作区读取失败" :description="registryError" color="warning" role="alert">
        <SButton size="sm" variant="outline" @click="initWorkspaces">重新读取</SButton>
      </SAlert>
      <SAlert v-if="activePlugin?.status === 'circuit_open'" color="warning" title="此插件已隔离"><SButton size="sm" @click="showPlugin(activePlugin.id)">前往体检</SButton></SAlert>
      <SAlert v-else-if="activePlugin?.conflictNotice" color="warning" title="插件冲突" :description="activePlugin.conflictNotice">
        <SButton size="sm" @click="showPlugin(activePlugin.id)">查看详情</SButton>
      </SAlert>
      <WorkspaceOverview v-else-if="activeTab === 'overview'"
        :project="folderBasename(projectRoot)" :workspace="activeWorkspace?.name"
        :snapshots="snapshots" :diagnostics="diagResult" :is-git="Boolean(currentWorktree)"
        :plugins="marketplace.plugins.value" :sources="activeWorkspace?.sources ?? []" :root="projectRoot"
        :feishu-session="feishuSession" :port-count="portsRead ? ports.length : undefined" :ai-agents="syncedTools"
        @preset="onboardingOpen = true" @detail="showPlugin" :snapshot-ready="snapshotReady" @snapshot="handleCreateSnapshot"
        @scan="runLintNow" @toggle-todo="handleToggleTodoStatus" @add-todo="openCreateTodoModal"
        :diagnostic-notice="diagnosticNotice" :check-error="selfCheckError" :health="health" :telemetry="telemetry" :todos="todos" :checks="selfCheck" :connecting="loading"
        @pick="handlePickTopbarDir" @connect="connectAndStart" @recheck="triggerSelfCheck(true)"
        @navigate="switchTab"
      />

      <!-- 0. AI 托管驾驶舱详情页 -->
      <CockpitPanel v-else-if="activeTab === 'cockpit'" :telemetry="telemetry" :project-root="projectRoot"
        :file-locks="fileLocks" :branch-overlaps="branchOverlaps" :overlap-warnings="overlapWarnings"
        @refresh-activity="pollLiveCockpit" @refresh-locks="refreshShieldState" @unlock="handleForceUnlock"
      />

      <OperationHistory v-else-if="activeTab === 'history'" :project-root="projectRoot" :plugins="marketplace.plugins.value" @request-confirm="requestConfirm" @restored="refreshRestoredData" />
      <DesktopDiagnostics v-else-if="activeTab === 'toolchain' && frontendDiagnosticsEnabled" :result="diagResult" :health="health"
        :notice="diagnosticNotice" :history="telemetry?.convergenceHistory ?? []" :preflight="preflight" :error="errorMsg"
        :project="projectRoot" :scanning="scanning" :loading="loading"
        @connect="connectAndStart" @scan="runLintNow"
        @copy="(value, label) => copyText('diagnostic', value, label)"
        @stop="requestConfirm({ title: '停止守护进程？', message: '将停止当前项目或工作区的后台守护进程。', confirmLabel: '停止', danger: true, onConfirm: stopCurrentDaemon })"
      />

      <DesktopSettings @presets="switchTab('plugins-hub')" @onboard="onboardingOpen = true" v-else-if="activeTab === 'settings'" :project-root="projectRoot" :version="desktopVersion"
        :notifications-enabled="notificationsEnabled" :shortcuts-enabled="shortcutsEnabled" :native="isTauriRuntime()"
        :cache-bytes="runtimeSnapshot?.kpis?.cacheBytes" @notifications="toggleNotifications"
        @shortcuts="shortcutsEnabled = $event" @workspaces="switchTab('workspaces')" @update="desktopUpdater?.show()"
        @copy="(value, label) => copyText('settings-path', value, label)" />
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
              description="请先通过顶部工作区入口添加本地项目目录；支持为同一工作区绑定多个仓库目录，零污染宿主仓库。"
            />
          </SCard>
        </div>
      </section>

      <section v-else-if="activeTab === 'todos'" class="page-content loom-todos">
          <header class="loom-workspace-heading">
            <div class="inline-group">
              <h1>待办队列</h1><STag size="sm" variant="soft">{{ todos.length }} 项</STag>
              <SSegment v-model="todoFilter" size="sm" :list-props="{ 'aria-label': '筛选待办状态' }"
                :items="[{ value: 'all', label: '全部' }, { value: 'pending', label: '待处理' }, { value: 'in-progress', label: '进行中' }, { value: 'done', label: '已完成' }]" />
            </div>
            <div class="inline-group">
              <SInput v-model="todoSearch" size="sm" class="search-field" placeholder="搜索待办…" :control-props="{ 'aria-label': '搜索待办' }" clearable />
              <SSelect v-model="todoPriority" size="sm" :trigger-props="{ 'aria-label': '筛选优先级' }"
                :items="[{ value: 'all', label: '所有优先级' }, { value: 'high', label: 'P1 高优' }, { value: 'normal', label: 'P2 普通' }]" />
              <SSegment v-model="todoView" size="sm" :list-props="{ 'aria-label': '待办视图' }"
                :items="[{ value: 'grid', label: '卡片' }, { value: 'table', label: '表格' }]" />
              <SButton v-if="hasTodoDraft" variant="outline" size="sm" @click="openCreateTodoModal">继续草稿</SButton>
              <SButton class="loom-primary-action" size="sm" @click="openCreateTodoModal">+ 新建待办</SButton>
            </div>
          </header>

          <p v-if="todoReadError" role="alert">{{ todoReadError }}</p>
          <WorkspaceTodoList v-else :todos="filteredTodos" :mode="todoView" :is-filtered="todoFilter !== 'all' || todoPriority !== 'all' || Boolean(todoSearch.trim())"
            @toggle="handleToggleTodoStatus" @edit="openEditTodoModal" @remove="handleDeleteTodo" @preview="lightboxSrc = $event" />

      </section>

      <SourceLibraryPage v-else-if="sourcePage" :key="sourcePage.id + ':' + (activeWorkspace?.path ?? '')"
        :page="sourcePage" :workspace="activeWorkspace" :ready="registryReady" :error="registryError" :save-source="storeSource" :delete-source="deleteSource"
        :show-sources="sourcePage.id !== 'sources-feishu' || feishuView === 'tables'"
        @notify="showToast" @request-confirm="requestConfirm">
        <div v-if="sourcePage.id === 'sources-feishu'" class="loom-workspace-heading">
          <h1>飞书表格与任务</h1>
          <SSegment v-model="feishuView" size="sm" :list-props="{ 'aria-label': '飞书工作区' }"
            :items="[{ value: 'tables', label: '多维表格' }, { value: 'tasks', label: '飞书任务 v2' }]" />
        </div>
        <FeishuConnection v-if="sourcePage.id === 'sources-feishu'" :session="feishuSession" :progress="feishuProgress" :action="feishuAction"
          :error="feishuError || feishuSession.error || ''" @bind="handleStartFeishuQr" @logout="handleLogoutFeishu"
          @install="handleInstallFeishuCli" @uninstall="handleUninstallFeishuCli" @check="runFeishuAction('check')"
          @open="url => openWorkspaceSourceLink(url).catch(err => showToast(String(err)))"
          @copy="url => copyText('feishu-grant', url, '授权链接')" />
        <FeishuTasksCard v-if="sourcePage.id === 'sources-feishu' && feishuView === 'tasks'" :session="feishuSession" />
      </SourceLibraryPage>

      <section v-else-if="activeSlot" class="page-content">
        <DesktopPageHeader :title="activeSlot.navSlot!.title" :description="activeSlot.description" />
        <STag>{{ activeSlot.status }}</STag>
        <SButton size="sm" @click="switchTab('plugins-hub')">管理插件</SButton>
      </section>
      <PluginMarketplace v-else-if="['plugins-hub', 'runtime'].includes(activeTab)" :key="projectRoot + ':' + activeTab" :marketplace="marketplace" :detail-id="detailId" @closed="detailId = ''" :runtime="activeTab === 'runtime'"
        @workspace="switchTab" @confirm="requestConfirm" @notify="showToast"
        @copy="(value, label) => copyText('marketplace', value, label)" />

      <section v-else-if="activeTab === 'port-radar'" class="page-content">
        <header class="loom-page-heading">
          <div><h1>端口与进程雷达</h1><p>本机 TCP 监听端点</p></div>
          <div class="inline-group">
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
              placeholder="搜索地址、端口、PID 或进程…" :control-props="{ 'aria-label': '搜索监听端口' }"
              clearable
            />
            <SButton color="primary" size="sm" :disabled="!portRadarEnabled" @click="refreshPorts"><SIcon :icon="pluginIcon('lucide:refresh-cw')" /> 刷新扫描</SButton>
          </div>
        </header>
        <DesktopMetrics label="监听端口指标" :items="portMetrics" />
        <SCard :scrollable="false" class="port-results">
          <SEmpty
            v-if="filteredPorts.length === 0"
            size="sm"
            :description="!portRadarEnabled ? '请在插件中心启用此工作区的端口雷达' : ports.length === 0 ? '暂无检测到监听端口，点击右上角「刷新扫描」刷新' : '当前筛选下无匹配端口，可切换上方筛选条件或「全部」查看'"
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
            <template #pid="{ row: p }">
              <span class="mono muted">{{ p.pid }}</span>
            </template>
            <template #address="{ row: p }">
              <span class="mono muted">{{ p.address }}</span>
            </template>
            <template #canTerminate="{ row: p }">
              <div class="inline-group port-actions">
              <SButton size="sm" variant="outline" @click="openPort(p)">打开 HTTP</SButton>
              <SButton size="sm" variant="outline" @click="copyText('port', p.address, '监听地址')">复制地址</SButton>
              <STag v-if="!p.canTerminate" color="accent" variant="soft" size="sm" title="系统核心进程受保护，不建议终止">系统保护</STag>
                <SButton
                  v-else
                  variant="outline"
                  color="destructive"
                  size="sm"
                  @click="confirmKillPid(p)"
                >
                  结束进程
                </SButton>
              </div>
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
            <SButton variant="pure" size="sm" @click="refreshGitSafety">刷新快照</SButton>
          </template>
          <div class="inline-group">
            <SInput v-model="snapshotLabel" size="sm" class="search-field" placeholder="快照标签（如 before-refactor）" clearable />
            <SButton color="primary" size="sm" :disabled="!worktrees.length || !snapshotReady" @click="handleCreateSnapshot">
              立即打安全快照
            </SButton>
          </div>
        </SCard>

        <SCard :scrollable="false" title="历史安全快照">
          <SEmpty v-if="!snapshots.length" size="sm"
            :description="worktrees.length ? '当前仓库暂无安全快照，可在上方创建。' : '请先选择本地 Git 仓库。'" />
          <SList v-else class="record-list">
            <SListItem v-for="snap in snapshots" :key="snap.refName" class="git-list-item">
              <div class="inline-group">
                <strong>{{ snap.label }}</strong>
                <STag variant="soft" size="sm" class="mono">{{ snap.sha.slice(0, 8) }}</STag>
              </div>
              <code>{{ snap.refName }}</code>
            </SListItem>
          </SList>
        </SCard>
      </section>

      <section v-else-if="activeTab === 'setup'" class="page-content loom-ai">
        <header class="loom-workspace-heading loom-ai-heading">
          <div class="inline-group"><h1>AI 接入与 Skills</h1><STag size="sm" variant="soft">{{ desktopVersion }}</STag></div>
          <SSegment v-model="aiView" size="sm" :list-props="{ 'aria-label': 'AI 接入视图' }"
            :items="[{ value: 'clients', label: 'AI 客户端 (4)' }, { value: 'skills', label: 'Skills' }, { value: 'mcp', label: 'MCP 端点' }]" />
          <SButton v-if="isTauriRuntime()" class="loom-primary-action" size="sm"
            :disabled="autoHarness.busy.value || !autoHarness.report.value?.enabled" @click="autoHarness.run('sync')">
            <SIcon :icon="pluginIcon('lucide:refresh-cw')" />一键同步全部
          </SButton>
        </header>
        <div v-if="aiView === 'clients'" class="loom-client-grid">
          <SCard v-for="guide in clientGuides" :key="guide.id" :scrollable="false" :content-props="{ class: 'loom-client-card' }">
            <div class="loom-client-heading">
              <span class="loom-client-icon"><SIcon :icon="pluginIcon(guide.id === 'codex' ? 'lucide:terminal' : guide.id === 'claude-code' ? 'lucide:sparkles' : guide.id === 'cursor' ? 'lucide:code-xml' : 'lucide:network')" /></span>
              <div><h2>{{ guide.id === 'codex' ? 'Codex CLI' : guide.name }}</h2><small>{{ guide.tag }}</small></div>
              <STag :color="installedAgents[guide.id] ? 'success' : 'accent'" variant="soft" size="sm">
                {{ installedAgents[guide.id] ? '已检测到' : '未检测到' }}
              </STag>
            </div>
            <SClipboard v-if="guide.blocks.find(block => block.format === 'JSON' || block.format === 'TOML')"
              class="loom-client-path" size="sm" variant="outline"
              :value="guide.blocks.find(block => block.format === 'JSON' || block.format === 'TOML')!.targetPath"
              :copy-text="guide.blocks.find(block => block.format === 'JSON' || block.format === 'TOML')!.targetPath"
              copied-text="已复制路径" />
            <p class="muted">{{ guide.tipTitle }}</p>
            <SButton size="sm" variant="outline" @click="showClientConfig(guide.id)">查看配置</SButton>
          </SCard>
        </div>
        <SCard v-if="aiView !== 'mcp'" title="本地 Skills 清单" title-as="h2" :description="'已检测到 ' + installedSkills.length + ' 项'"
          split :scrollable="false" :content-props="{ class: 'loom-skills-list' }">
          <SEmpty v-if="!installedSkills.length" size="sm" description="当前没有检测到已安装的 Skills" />
          <div v-for="skill in installedSkills" :key="skill.name" class="loom-settings-row">
            <code>{{ skill.name }}</code><span class="muted">常驻 {{ skill.alwaysOnTokens }} · 按需 {{ skill.triggerTokens }} tokens</span>
          </div>
          <template #footer><SButton variant="outline" size="sm" @click="switchTab('skills-hub')">管理本地 Skills</SButton></template>
        </SCard>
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
        <div v-if="aiView === 'mcp'" id="client-configuration" tabindex="-1" class="section-stack">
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
                  <STag :color="!item.unavailable && integrationToggles[item.key] ? 'primary' : 'accent'" variant="soft" size="sm">{{ item.tag }}</STag>
                  <STag v-if="item.unavailable" color="accent" variant="soft" size="sm">当前平台不可用</STag>
                  <STag
                    v-else-if="!['includeChromeDevTools', 'includeModernWebGuidance', 'includeWindowsMcp', 'includeMacPeekaboo'].includes(item.key)"
                    color="success"
                    variant="soft"
                    size="sm"
                  >随包内置</STag>
                  <STag
                    v-else-if="item.key === 'includeWindowsMcp'"
                    :color="runtimePrereqs.externalMcp?.['windows-mcp'] ? 'primary' : 'accent'"
                    variant="soft"
                    size="sm"
                  >{{ runtimePrereqs.externalMcp?.['windows-mcp'] ? '已找到启动程序' : '需安装 Windows-MCP 或 uv' }}</STag>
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
                  :model-value="!item.unavailable && integrationToggles[item.key]" :disabled="item.unavailable"
                  :control-props="{ 'aria-label': item.label }"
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
        </div>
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
  </DesktopShell>
  <OnboardingModal v-if="onboardingOpen" :catalog="marketplace.plugins.value" :minimal-disabled="Boolean(projectRoot) && !presetReady()"
    @dismiss="dismissOnboarding" @minimal="enterMinimalWorkspace" @enter="enterWorkspace" />

        <TodoComposerModal
          v-if="todoModalOpen || activeTab === 'todos'"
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
          class="image-popup loom-dialog"
          @update:open="(open) => { if (!open) lightboxSrc = null }"
        >
          <img v-if="lightboxSrc" :src="lightboxSrc" class="preview-image" alt="待办附件截图" />
        </SDialog>

    <ConfirmActionDialog
      :request="pendingConfirmation"
      @cancel="dismissConfirmDialog"
      @confirm="acceptConfirmDialog"
    />
  </SConfigProvider>
</template>

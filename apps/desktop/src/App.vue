<script setup lang="ts">
import type { AgentTaskPacket, DaemonHealthResult, GetDiagnosticsResult, QuiteerPluginManifest, TaskPacketListItem, TelemetrySnapshot } from '@shadow/protocol';
import { SAlert, SAppShell, SAvatar, SButton, SCard, SCheckbox, SConfigProvider, SDialog, SEmpty, SInput, SList, SListItem, SSegment, SSelect, SSeparator, SSwitch, STable, STag, toast, type TableColumn } from '@vean/ui';
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import {
  createSafetySnapshot,
  detectInstalledAgents,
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
  listenTrayEvents,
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
  loadWorkspacesRegistry,
  saveWorkspacesRegistry,
  type RegisteredWorkspace,
  getFeishuSessionStatus,
  pullWorkspaceSource,
  startRealFeishuQrLogin,
  logoutFeishu,
  type FeishuSessionState,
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
  type TodoAttachmentUpload,
} from './composables/useShadowBridge';
import { buildAgentAdapterGuides, DEFAULT_AGENT_BUNDLE_OPTIONS, type AgentAdapterId } from './modules/agent-adapters';
import { runShadowEngine, type ShadowEngineAction } from './composables/useShadowBridge';
import { DESKTOP_MODULES } from './modules/registry';
import { CURATED_SKILLS, type CuratedSkillEntry } from './modules/skills-catalog';
import ConfirmActionDialog, { type ConfirmationRequest } from './components/ConfirmActionDialog.vue';
import DesktopThemeControls from './components/DesktopThemeControls.vue';
import TodoComposerModal from './components/TodoComposerModal.vue';

const urlParams = new URLSearchParams(window.location.search);
const popoutModuleId = ref<string | null>(urlParams.get('popout'));
const poppedModules = ref<string[]>([]);
// 主窗口默认展示清爽「总览首页 (overview)」，点击卡片进入详情页；独立窗口直接渲染对应详情页
const activeTab = ref<string>(popoutModuleId.value || 'overview');
const overviewModules = [
  ...DESKTOP_MODULES,
  {
    id: 'setup',
    name: '一键接入 AI 工具',
    description: '自动探测 Claude Code / 反重力 / Codex / Cursor，带 .bak 备份一键写入与黄金套装勾选。',
    badge: '4 端零配置',
  },
];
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

const avatarFailed = ref(false);
const loading = ref(false);
const errorMsg = ref<string | null>(null);
const copiedKey = ref<string | null>(null);
let unlistenTray: (() => void) | null = null;
let unlistenDock: (() => void) | null = null;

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
      ['git-safety', 'Git 安全', 'lucide:git-branch'],
    ],
  },
  {
    title: '工具链',
    icon: 'lucide:wrench',
    tabs: [
      ['toolchain', '诊断与引擎', 'lucide:stethoscope'],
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
const engineOutput = ref('');
const engineBusy = ref(false);
watch(projectRoot, () => { engineOutput.value = ''; });
async function runEngine(action: ShadowEngineAction) {
  const project = projectRoot.value;
  engineBusy.value = true;
  try {
    const result = await runShadowEngine(project, action);
    if (project === projectRoot.value) engineOutput.value = result;
    void dbAppendRuntimeLog(project, 'info', action, result.slice(0, 4000));
  } catch (err) {
    const msg = String(err);
    if (project === projectRoot.value) engineOutput.value = msg;
    void dbAppendRuntimeLog(project, 'error', action, msg);
  } finally { engineBusy.value = false; }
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
  await request?.onConfirm();
}
async function triggerSelfCheck(manual = false): Promise<void> {
  selfCheck.value = await runStartupSelfCheck();
  if (manual) showToast(`启动自检完成：${selfCheck.value.items.filter((i) => i.ok).length}/${selfCheck.value.items.length} 项通过`);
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
  void dbSetSetting('notify', notificationsEnabled.value ? '1' : '0');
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
  const picked = await pickWorkspaceDirectory();
  if (picked.cancelled || !picked.path) return;
  projectRoot.value = picked.path;
  localStorage.setItem('quiteer_last_project', picked.path);
  const existing = workspaces.value.find((w) => workspaceFolders(w).includes(picked.path!));
  if (existing) {
    selectedWorkspaceId.value = existing.id;
  } else {
    const ws: RegisteredWorkspace = {
      id: `ws-${Date.now().toString(36)}`,
      name: picked.name || folderBasename(picked.path),
      path: picked.path,
      folders: [picked.path],
      sources: [],
    };
    workspaces.value.unshift(ws);
    selectedWorkspaceId.value = ws.id;
    await saveWorkspacesRegistry(workspaces.value);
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
  loading.value = true;
  errorMsg.value = null;
  try {
    await startManagedDaemon(projectRoot.value);
    const [h, d, pf, tel] = await Promise.all([
      queryDaemonHealth(projectRoot.value),
      queryDiagnostics(projectRoot.value),
      runProjectPreflight(projectRoot.value),
      queryTelemetry(projectRoot.value),
    ]);
    health.value = h;
    folderHealthMap.value = { ...folderHealthMap.value, [targetRoot]: h };
    diagResult.value = d;
    preflight.value = pf;
    telemetry.value = tel;
    void dbSetSetting('last_project', targetRoot);
    if (tel?.recentEvents?.length) {
      void dbSyncTelemetry(targetRoot, tel.recentEvents);
    }
    lastErrorCount = h.summary.errorCount;
    await updateTrayStatus(
      `${h.summary.errorCount} 错误 · ${h.summary.warningCount} 警告 (${h.projectHash})`,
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
    health.value = null;
    diagResult.value = null;
    errorMsg.value = err instanceof Error ? err.message : String(err);
    await updateTrayStatus('未连接守护进程');
  } finally {
    loading.value = false;
  }
}

async function stopCurrentDaemon(): Promise<void> {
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
  try {
    await triggerIncrementalLint(projectRoot.value);
    const d = await queryDiagnostics(projectRoot.value);
    diagResult.value = d;
    await updateTrayStatus(`${d.summary.errorCount} 错误 · ${d.summary.warningCount} 警告`);
    showToast('增量 Lint 扫描完成');
    pushNotify(
      'Quiteer Loom 扫描完成',
      `当前 ${d.summary.errorCount} 个错误，${d.summary.warningCount} 个警告。`,
    );
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : String(err);
  }
}

const activePluginWorkspacePath = computed(() => selectedWorkspace.value?.path || projectRoot.value);

async function refreshPluginsAndTasks(): Promise<void> {
  const targetRoot = activePluginWorkspacePath.value;
  const [plugins, tasks] = await Promise.all([
    discoverExternalPlugins(),
    queryTasks(targetRoot),
  ]);
  externalPlugins.value = plugins;
  taskList.value = tasks;
  if (tasks.length > 0) {
    selectedTask.value = await queryTaskPacketVersion(targetRoot, tasks[0].taskId);
  } else {
    selectedTask.value = null;
  }
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatTokens(tokens: number): string {
  if (tokens >= 1_000_000_000) return `${(tokens / 1_000_000_000).toFixed(2).replace(/\.?0+$/, '')}B`;
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(2).replace(/\.?0+$/, '')}M`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1).replace(/\.?0+$/, '')}K`;
  return String(tokens);
}

async function selectTaskItem(taskId: string, version?: number): Promise<void> {
  const detail = await queryTaskPacketVersion(activePluginWorkspacePath.value, taskId, version);
  selectedTask.value = detail;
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
    await selectTaskItem(taskId);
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
- 待办队列：当用户询问「我还有待办不 / 还有什么待办 / 忘了什么 / 下一步做什么」或任务完成准备收尾时，必须优先调用 \`shadow-toolchain\` MCP 的 \`list_todos\` 工具读取 Quiteer Loom 待办队列并如实告知用户；完成后调用 \`update_todo\` 标记 \`done\`。
- 查栈：开局优先跑 \`shadow-check context\`（或 \`get_project_context\`），少翻配置文件。
- 防改崩：动公共模块前跑 \`shadow-check impact <file>\`；多文件重构前先 \`shadow-check snapshot\`。
- 质检与格式化：改完 \`.ts/.vue\` 跑 \`shadow-check <files> --fresh\`（或 \`get_diagnostics\`），需要格式化时用 \`format_files\`（或 \`shadow-check fmt\`），不跑冷启动全量 \`eslint\`/\`vue-tsc\`/\`prettier\`。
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
const todoModalOpen = ref(false);
const editingTodo = ref<WorkspaceTodoItem | null>(null);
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
const selectedWorkspaceId = ref('');
const feishuSession = ref<FeishuSessionState>({ loggedIn: false });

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
async function handleStartFeishuQr(): Promise<void> {
  feishuLoggingIn.value = true;
  try {
    feishuSession.value = await startRealFeishuQrLogin();
    showToast(`飞书扫码授权成功：${feishuSession.value.userName ?? '已授权'}`);
  } catch (err) {
    showToast(err instanceof Error ? err.message : String(err));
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
      try {
        await logoutFeishu();
        feishuSession.value = { loggedIn: false };
        showToast('已退出飞书登录');
      } catch (error) {
        showToast(`退出飞书登录失败：${error instanceof Error ? error.message : String(error)}`);
      }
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
  () => workspaces.value.find((w) => w.id === selectedWorkspaceId.value) ?? workspaces.value[0],
);
const workspaceSelectItems = computed(() =>
  workspaces.value.map((ws) => ({
    value: ws.id,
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
    value: ws.id,
    label: `${ws.name}${isWorkspaceActive(ws) ? ' (当前激活)' : ''}`,
  })),
);
const sourceKindOptions = [
  { value: 'feishu-table', label: '飞书表格 / Bug 表' },
  { value: 'lanhu', label: '蓝湖原型' },
  { value: 'mastergo', label: 'MasterGo 设计稿' },
  { value: 'custom', label: '自定义' },
];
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

async function initWorkspaces(): Promise<void> {
  const saved = await loadWorkspacesRegistry();
  workspaces.value = saved;
  selectedWorkspaceId.value = saved[0]?.id ?? '';
  if (saved.length === 0) {
    projectRoot.value = '';
    localStorage.removeItem('quiteer_last_project');
    health.value = null;
  }
}

async function handlePickWorkspaceDir(): Promise<void> {
  const picked = await pickWorkspaceDirectory();
  if (picked.cancelled || !picked.path) return;
  const existing = workspaces.value.find((w) => workspaceFolders(w).includes(picked.path!));
  if (existing) {
    selectedWorkspaceId.value = existing.id;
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
  selectedWorkspaceId.value = ws.id;
  await saveWorkspacesRegistry(workspaces.value);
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
  await saveWorkspacesRegistry(workspaces.value);
  showToast(`工作区名称已更新为「${nextName}」`);
}

async function handleAddWorkspaceFolder(): Promise<void> {
  const ws = selectedWorkspace.value;
  if (!ws) return;
  const picked = await pickWorkspaceDirectory();
  if (picked.cancelled || !picked.path) return;
  const folders = workspaceFolders(ws);
  if (folders.includes(picked.path)) {
    showToast('该文件夹已在当前工作区中');
    return;
  }
  ws.folders = [...folders, picked.path];
  await saveWorkspacesRegistry(workspaces.value);
  showToast(`已添加源文件夹：${folderBasename(picked.path)}`);
}

async function handleSetPrimaryFolder(folderPath: string): Promise<void> {
  const ws = selectedWorkspace.value;
  if (!ws || ws.path === folderPath) return;
  const folders = workspaceFolders(ws);
  ws.path = folderPath;
  ws.folders = folders.includes(folderPath) ? folders : [folderPath, ...folders];
  await saveWorkspacesRegistry(workspaces.value);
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
      await saveWorkspacesRegistry(workspaces.value);
      showToast(`已移除源文件夹：${folderBasename(folderPath)}`);
    },
  });
}

function switchTopbarWorkspace(wsId: string): void {
  const ws = workspaces.value.find((w) => w.id === wsId);
  if (ws) activateWorkspace(ws);
}

function switchTopbarFolder(folderPath: string): void {
  if (!folderPath.trim()) return;
  projectRoot.value = folderPath;
  localStorage.setItem('quiteer_last_project', folderPath);
  void connectAndStart();
  void refreshTodos();
  void refreshShieldState();
}

function activateWorkspace(ws: RegisteredWorkspace): void {
  projectRoot.value = ws.path;
  localStorage.setItem('quiteer_last_project', ws.path);
  selectedWorkspaceId.value = ws.id;
  showToast(`已切换当前激活工作区：${ws.name}`);
  void connectAndStart();
  void refreshTodos();
  void refreshShieldState();
}

async function handleDeleteWorkspace(id: string): Promise<void> {
  const target = workspaces.value.find((w) => w.id === id);
  requestConfirm({
    title: `移除工作区「${target?.name ?? id}」？`,
    message: '仅移除工作区列表及已关联的外部链接配置，不会删除你电脑上的任何代码文件。',
    confirmLabel: '确认移除',
    danger: true,
    onConfirm: async () => {
      workspaces.value = workspaces.value.filter((w) => w.id !== id);
      if (selectedWorkspaceId.value === id) {
        selectedWorkspaceId.value = workspaces.value[0]?.id ?? '';
      }
      if (target && isWorkspaceActive(target)) {
        projectRoot.value = workspaces.value[0]?.path ?? '';
        if (projectRoot.value) localStorage.setItem('quiteer_last_project', projectRoot.value);
        else localStorage.removeItem('quiteer_last_project');
      }
      await saveWorkspacesRegistry(workspaces.value);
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
  try {
    await saveWorkspaceSource(ws.path, item);
  } catch (error) {
    showToast(`保存链接失败：${error instanceof Error ? error.message : String(error)}`);
    return;
  }
  const targetKey = editingSourceAlias.value ?? alias;
  const idx = ws.sources.findIndex((s) => s.alias === targetKey);
  if (idx >= 0) ws.sources[idx] = item;
  else ws.sources.unshift(item);
  sourceFormOpen.value = false;
  await saveWorkspacesRegistry(workspaces.value);
  showToast(`已保存到工作区「${ws.name}」：${item.label}`);
}

const pullingFeishuSource = ref('');

async function handlePullFeishuSource(source: WorkspaceSourceItem): Promise<void> {
  const workspace = selectedWorkspace.value;
  if (!workspace || pullingFeishuSource.value) return;
  pullingFeishuSource.value = source.alias;
  try {
    await saveWorkspaceSource(workspace.path, source);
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
      ws.sources = ws.sources.filter((s) => s.alias !== alias);
      await saveWorkspacesRegistry(workspaces.value);
      await removeWorkspaceSource(ws.path, alias);
      showToast(`已移除链接 ${alias}`);
    },
  });
}

async function refreshTodos(): Promise<void> {
  hasTodoDraft.value = Boolean(localStorage.getItem(todoDraftKey.value));
  if (!projectRoot.value.trim()) {
    todos.value = [];
    return;
  }
  const list = await queryWorkspaceTodos(projectRoot.value);
  todos.value = list;
  void dbSyncTodos(projectRoot.value, list);
}

function openCreateTodoModal(): void {
  editingTodo.value = null;
  todoModalOpen.value = true;
}

function openEditTodoModal(todo: WorkspaceTodoItem): void {
  editingTodo.value = todo;
  todoModalOpen.value = true;
}

async function handleTodoModalSubmit(payload: {
  id?: string;
  title: string;
  note?: string;
  contentHtml?: string;
  priority: 'high' | 'normal';
  status: 'pending' | 'in-progress' | 'done';
  attachments?: TodoAttachmentUpload[];
}): Promise<void> {
  if (!projectRoot.value.trim()) {
    showToast('请先选择或新建一个工作区目录');
    return;
  }
  try {
    if (!health.value) {
      await connectAndStart();
    }
    if (payload.id) {
      const target = todos.value.find((t) => t.id === payload.id);
      await editWorkspaceTodoItem(projectRoot.value, {
        id: payload.id,
        title: payload.title,
        note: payload.note,
        contentHtml: payload.contentHtml,
        attachments: payload.attachments,
        priority: payload.priority,
        status: payload.status,
      });
      if (target) {
        target.title = payload.title;
        target.note = payload.note;
        target.contentHtml = payload.contentHtml;
        target.priority = payload.priority;
        target.status = payload.status;
      }
      showToast(`已更新待办 ${payload.id}`);
      return;
    }

    const created = await createWorkspaceTodo(projectRoot.value, {
      title: payload.title,
      note: payload.note,
      contentHtml: payload.contentHtml,
      attachments: payload.attachments,
      priority: payload.priority,
    });
    if (created) {
      todos.value.unshift(created);
    } else {
      await refreshTodos();
    }
    showToast('已创建工作区待办，Harness 空闲时将自动感知');
  } catch (err) {
    showToast(`待办保存失败：${err instanceof Error ? err.message : String(err)}`);
  }
}

async function handleToggleTodoStatus(todo: WorkspaceTodoItem): Promise<void> {
  const nextStatus = todo.status === 'done' ? 'pending' : 'done';
  await editWorkspaceTodoItem(projectRoot.value, { id: todo.id, status: nextStatus });
  todo.status = nextStatus;
}

async function handleDeleteTodo(id: string): Promise<void> {
  requestConfirm({
    title: `删除待办 ${id}？`,
    message: '删除后该待办条目将从当前工作区待办队列中永久移除，无法撤销。',
    confirmLabel: '确认删除',
    danger: true,
    onConfirm: async () => {
      await removeWorkspaceTodoItem(projectRoot.value, id);
      todos.value = todos.value.filter((t) => t.id !== id);
      showToast(`已删除待办 ${id}`);
    },
  });
}

const currentDetailTitle = computed(() => {
  if (activeTab.value === 'workspaces') return '工作区配置';
  if (activeTab.value === 'todos') return '工作区待办';
  if (activeTab.value === 'setup') return '一键接入 AI 工具';
  return DESKTOP_MODULES.find((m) => m.id === activeTab.value)?.name ?? '工作台';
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

const cameFromOverview = ref(false);
const showWorkspaceTopbar = computed(() =>
  ['overview', 'cockpit', 'toolchain', 'git-safety'].includes(activeTab.value),
);

function switchTab(id: string, fromOverview = false): void {
  cameFromOverview.value = id !== 'overview' && fromOverview;
  activeTab.value = id;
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

onMounted(async () => {
  const dbSettings = await dbGetAllSettings();
  if (dbSettings.notify === '0' || dbSettings.notify === '1') {
    notificationsEnabled.value = dbSettings.notify === '1';
    localStorage.setItem('quiteer_notify', dbSettings.notify);
  }
  if (!projectRoot.value.trim() && dbSettings.last_project) {
    projectRoot.value = dbSettings.last_project;
  }
  installedAgents.value = await detectInstalledAgents();
  runtimePrereqs.value = await detectRuntimePrereqs();
  void triggerSelfCheck(false);
  await initWorkspaces();
  if (!projectRoot.value.trim() && workspaces.value.length > 0) {
    projectRoot.value = workspaces.value[0].path;
    localStorage.setItem('quiteer_last_project', projectRoot.value);
  }
  void refreshFeishuSession();
  if (projectRoot.value.trim()) {
    installedSkills.value = await listInstalledSkills(projectRoot.value);
    void refreshTodos();
    const historyEvents = await dbQueryTelemetryHistory(projectRoot.value, 60);
    if (historyEvents.length > 0 && !telemetry.value) {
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
  unlistenTray = await listenTrayEvents({
    onQuickScan: () => void runLintNow(),
    onQuickSnapshot: () => void handleCreateSnapshot(),
    onNavigate: (tab) => switchTab(tab),
  });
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
  } else {
    pollTimer = window.setInterval(() => void pollLiveCockpit(), 4000);
  }
});

function formatTime(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  } catch {
    return iso;
  }
}

const TOOL_LABELS: Record<string, string> = {
  get_diagnostics: '实时诊断（Lint + 类型）',
  trigger_lint: '增量 Lint 扫描',
  format_files: '代码格式化（oxfmt）',
  get_project_context: '项目技术栈速查',
  get_repo_map: '仓库目录与导出骨架',
  read_code_skeleton: '读取代码结构骨架',
  get_file_impact: '文件影响面分析',
  check_ipc_bridge: 'IPC 通信桥校验',
  create_snapshot: '创建 Git 安全快照',
  list_todos: '读取工作区待办',
  add_todo: '新增工作区待办',
  update_todo: '更新工作区待办',
  update_todo_status: '更新待办状态',
  delete_todo: '删除工作区待办',
  list_sources: '列出外部数据源',
  pull_source: '拉取外部数据源',
  report_back_source: '回写外部数据源',
  get_task_packet: '读取任务包详情',
  list_file_locks: '查看文件互斥锁',
  release_file_locks: '释放文件互斥锁',
  scan_branch_overlaps: '分支文件重叠扫描',
  generate_release_notes: '生成 QA 回归清单',
  config_hot_reload: '配置热重载',
  run_shadow_build: '影子隔离构建',
  start_shadow_dev: '启动影子开发服务',
  stop_shadow_dev: '停止影子开发服务',
  get_runtime_logs: '查看影子运行日志',
};

function toolDisplayName(tool: string): string {
  return TOOL_LABELS[tool] ?? tool;
}

function maxConvergenceError(): number {
  const list = telemetry.value?.convergenceHistory ?? [];
  return Math.max(1, ...list.map((p) => p.errorCount));
}

async function pollLiveCockpit(): Promise<void> {
  if (!health.value || pollInFlight || document.hidden) return;
  pollInFlight = true;
  try {
    const h = await queryDaemonHealth(projectRoot.value);
    const tel = await queryTelemetry(projectRoot.value);
    health.value = h;
    telemetry.value = tel;
    if (tel?.recentEvents?.length) {
      void dbSyncTelemetry(projectRoot.value, tel.recentEvents);
    }
    await updateTrayStatus(
      `${h.summary.errorCount} 错误 · 省 ${formatTokens(tel.totalTokensSaved)} Tokens`,
    );

    // 精准通知 1：从有错收敛到 0 错误（可验收）
    if (lastErrorCount !== null && lastErrorCount > 0 && h.summary.errorCount === 0) {
      pushNotify('Quiteer Loom · 全量错误已清零', 'AI 本轮修改已收敛至 0 错误，可以验收了。');
    }
    lastErrorCount = h.summary.errorCount;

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
  } catch {
    // 静默跳过单次轮询失败
  } finally {
    pollInFlight = false;
  }
}

onUnmounted(() => {
  unlistenTray?.();
  unlistenDock?.();
  if (pollTimer !== null) window.clearInterval(pollTimer);
});

const activityColumns: TableColumn<TelemetrySnapshot['recentEvents'][number]>[] = [
  { accessorKey: 'timestamp', header: '时间' },
  { accessorKey: 'caller', header: '来源 Agent' },
  { id: 'displayName', accessorFn: (event) => toolDisplayName(event.tool), header: '动作名称' },
  { accessorKey: 'tool', header: '调用工具' },
  { accessorKey: 'files', header: '目标文件' },
  { accessorKey: 'durationMs', header: '耗时' },
  { accessorKey: 'status', header: '结果' },
  { accessorKey: 'estimatedTokensSaved', header: '省流' },
];

const portColumns: TableColumn<(typeof filteredPorts.value)[number]>[] = [
  { accessorKey: 'port', header: '端口' },
  { accessorKey: 'command', header: '进程名' },
  { accessorKey: 'meta', header: '分类 / 说明' },
  { accessorKey: 'pid', header: 'PID' },
  { accessorKey: 'address', header: '监听地址' },
  { accessorKey: 'canTerminate', header: '操作' },
];
</script>

<template>
  <SConfigProvider persist-theme :toast="{ position: 'bottom-right' }">
  <SAppShell
    class="desktop-shell"
    mode="sidebar"
    :is-mobile="false"
    :model-value="activeTab"
    :items="appShellMenuItems"
    :breadcrumb-visible="!popoutModuleId"
    :trigger-visible="!popoutModuleId"
    :layout-props="{
      sidebarWidth: 168,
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
      <div style="display: flex; flex-direction: column; min-width: 0">
        <span class="brand-title">Quiteer Loom</span>
        <span class="brand-sub inline-group">
          <span class="mini-dot" :class="{ muted: !health }" />
          {{ isTauriRuntime() ? '托盘常驻' : '预览模式' }}
        </span>
      </div>
    </template>

    <template #sidebar-start>
      <div class="sidebar-settings">
        <template v-if="workspaces.length > 0">
          <SSelect
            :model-value="activeWorkspace?.id ?? ''"
            :items="workspaceSelectItems"
            size="xs"
            placeholder="选择工作区..."
            style="width: 100%"
            @update:model-value="(val) => val && switchTopbarWorkspace(String(val))"
          />
          <SSelect
            v-if="activeWorkspace"
            :model-value="projectRoot"
            :items="activeFolderSelectItems"
            size="xs"
            placeholder="选择仓库..."
            style="width: 100%"
            :title="projectRoot || '切换当前工作区内的源文件夹'"
            @update:model-value="(val) => val && switchTopbarFolder(String(val))"
          />
          <div style="display: flex; align-items: center; justify-content: space-between; gap: 4px; padding: 2px 2px 0">
            <span class="muted inline-group">
              <span class="mini-dot" :class="{ muted: !health }" />
              {{ health ? '守护中' : '未启动' }}
            </span>
            <SButton
              color="primary"
              variant="soft"
              size="xs"
              style="height: 20px; padding: 0 6px; font-size: 10.5px"
              :disabled="loading || !projectRoot.trim()"
              @click="connectAndStart"
            >
              {{ loading ? '...' : health ? '同步' : '启动' }}
            </SButton>
          </div>
        </template>
        <SButton v-else color="primary" variant="soft" size="xs" style="width: 100%" @click="handlePickTopbarDir">
          + 新建工作区
        </SButton>
        <SSeparator />
      </div>
    </template>

    <template #sidebar-end>
      <div class="sidebar-settings">
        <DesktopThemeControls />
        <div class="sidebar-setting">
          <span>通知</span>
          <SSwitch
            :model-value="notificationsEnabled"
            :control-props="{ 'aria-label': '系统通知' }"
            size="xs"
            @update:model-value="toggleNotifications"
          />
        </div>
        <SSeparator />
        <div class="inline-group">
          <SAvatar src="https://github.com/TaiAiAc.png" alt="Quiteer" fallback-label="Q" size="xs" />
          <span>Quiteer</span>
        </div>
      </div>
    </template>

    <template #header>
      <div v-if="popoutModuleId" class="inline-group">
        <span class="mini-dot" />
        <span class="panel-title">Quiteer Loom · {{ currentDetailTitle }}（独立窗口）</span>
      </div>
    </template>

    <template #header-end>
      <div v-if="!popoutModuleId && activeTab !== 'overview'" class="inline-group">
        <SButton v-if="cameFromOverview" variant="pure" size="xs" @click="switchTab('overview')">← 返回工作台</SButton>
        <SButton
          color="primary"
          variant="soft"
          size="xs"
          title="弹出独立窗口展示本详情页，主窗口将自动回到工作台"
          @click="handlePopoutCurrent"
        >
          ↗ 弹出独立窗口
        </SButton>
      </div>
    </template>

      <!-- 主窗口总览首页（干净网格卡片入口） -->
      <section v-if="activeTab === 'overview'" class="page-content">
        <h1 class="page-title">工作台</h1>
        <SCard size="sm" :scrollable="false" v-if="selfCheck">
          <div class="inline-group" style="justify-content: space-between; flex-wrap: wrap; gap: 8px">
            <div class="inline-group" style="flex-wrap: wrap; gap: 6px">
              <STag :color="selfCheck.ok ? 'primary' : 'accent'" variant="soft" size="sm">
                {{ selfCheck.ok ? '启动自检通过' : '启动自检有提醒' }} ({{ selfCheck.items.filter((i) => i.ok).length }}/{{ selfCheck.items.length }})
              </STag>
              <STag v-for="item in selfCheck.items" :key="item.id" :color="item.ok ? 'primary' : 'accent'" variant="soft" size="sm" :title="item.detail">
                {{ item.ok ? '✓' : '!' }} {{ item.label }}
              </STag>
            </div>
            <SButton variant="pure" size="xs" @click="triggerSelfCheck(true)">重新自检</SButton>
          </div>
        </SCard>
        <SAlert
          color="primary"
          variant="soft"

          title="让你的 Agent 使用 Quiteer Loom"
        >
          <div style="display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 10px">
            <span>在桌面端整理项目资料和待办。接入后，Agent 可以在自己的工作流里查询待办、获取代码诊断。</span>
            <SButton color="primary" size="sm" @click="switchTab('setup', true)">一键接入 AI 工具</SButton>
          </div>
        </SAlert>

        <div v-if="telemetry" class="tiles-grid">
          <SCard size="sm" :scrollable="false">
            <div class="muted">累计 Agent 调用</div>
            <div class="metric-value">{{ telemetry.totalCalls }} 次</div>
            <div class="muted">Codex {{ telemetry.byCaller.codex ?? 0 }} · 反重力 {{ telemetry.byCaller.antigravity ?? 0 }}</div>
          </SCard>
          <SCard size="sm" :scrollable="false">
            <div class="muted">平均响应延迟</div>
            <div class="metric-value"><span class="mini-dot" />{{ telemetry.avgLatencyMs }} ms</div>
            <div class="muted">Unix Socket / Named Pipe</div>
          </SCard>
          <SCard size="sm" :scrollable="false">
            <div class="muted">累计节省上下文</div>
            <div class="metric-value" :title="`~${telemetry.totalTokensSaved.toLocaleString()} Tokens`">~{{ formatTokens(telemetry.totalTokensSaved) }} Tokens</div>
            <div class="muted">极简诊断与任务包压缩</div>
          </SCard>
          <SCard size="sm" :scrollable="false">
            <div class="muted">当前项目诊断</div>
            <div class="metric-value">{{ health ? health.summary.errorCount + ' 个错误' : '等待诊断' }}</div>
            <div v-if="telemetry.loopAlerts.length" class="muted">{{ telemetry.loopAlerts.length }} 项死循环预警</div>
            <SButton v-if="health" variant="pure" size="xs" @click="switchTab('toolchain', true)">查看诊断</SButton>
          </SCard>
        </div>

        <div class="tiles-grid">
          <SCard
            v-for="mod in overviewModules"
            :key="mod.id"
            :title="mod.name"
            title-as="h2"
            :description="mod.description"
            size="sm"
          >
            <template #extra>
              <STag :color="poppedModules.includes(mod.id) ? 'primary' : 'accent'" variant="soft" size="sm">
                {{ poppedModules.includes(mod.id) ? '独立窗口中 ↗' : mod.badge }}
              </STag>
            </template>
            <template #footer>
              <SButton
                color="primary"
                variant="soft"
                size="sm"
                :aria-label="'进入' + mod.name"
                @click="switchTab(mod.id, true)"
              >
                进入详情页 →
              </SButton>
            </template>
          </SCard>
        </div>
      </section>

      <!-- 0. AI 托管驾驶舱详情页 -->
      <section v-else-if="activeTab === 'cockpit'" class="page-content">
        <SCard size="sm" :scrollable="false" :header-props="{ class: 'panel-heading' }">
          <template #header>
            <div>
              <h2 class="panel-title">v0.2.0 跨会话文件互斥锁（PreToolUse 毫秒级硬拦截）</h2>
              <div class="muted">单目录多开会话时自动持有 10 分钟文件租约，其他会话试图改同一文件将被 <code>shadow-check guard</code> 以退出码 2 拦截。</div>
            </div>
            <div class="inline-group">
              <SButton variant="pure" size="xs" @click="refreshShieldState">刷新锁表</SButton>
              <SButton v-if="fileLocks.length > 0" variant="pure" size="xs" @click="handleForceUnlock(undefined, true)">全部解锁</SButton>
            </div>
          </template>
          <SEmpty v-if="fileLocks.length === 0" size="sm" description="当前无活跃文件锁，所有文件均可安全编辑" />
          <SList size="sm" class="record-list">
            <SListItem v-for="lk in fileLocks" :key="lk.file">
              <div class="record-row">
                <div style="flex: 1; min-width: 0">
                  <div class="inline-group">
                    <STag color="primary" variant="soft" size="sm">{{ lk.caller }}:{{ lk.sessionId }}</STag>
                    <strong class="mono">{{ lk.file }}</strong>
                  </div>
                </div>
                <SButton variant="pure" size="xs" @click="handleForceUnlock(lk.file, false)">强制解锁</SButton>
              </div>
            </SListItem>
          </SList>
        </SCard>

        <SCard size="sm" :scrollable="false" :header-props="{ class: 'panel-heading' }" v-if="branchOverlaps.length > 0">
          <template #header>
            <h2 class="panel-title">多分支 / Worktree 重叠文件红灯表 ({{ branchOverlaps.length }})</h2>
          </template>
          <SList size="sm" class="record-list">
            <SListItem v-for="ov in branchOverlaps" :key="ov.file">
              <div class="record-row">
                <div style="flex: 1; min-width: 0">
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

        <SAlert
          v-else
          color="primary"
          variant="soft"

          :title="telemetry?.acceptanceReady ? '托管状态 · 当前 0 错误，可随时验收' : '托管状态 · Codex / 反重力工具底座实时监控中'"
          description="所有 Agent 调用的诊断、上下文与增量扫描均实时汇聚于此；顺畅运行时静默驻留托盘，仅在「清零可验收」或「同错卡死 ≥3 次」时弹窗提醒。"
        />

        <div v-if="telemetry" class="tiles-grid">
          <SCard size="sm" :scrollable="false">
            <div class="muted">累计 Agent 调用</div>
            <div class="metric-value">{{ telemetry.totalCalls }} 次</div>
            <div class="muted">
              Codex {{ telemetry.byCaller.codex ?? 0 }} · 反重力 {{ telemetry.byCaller.antigravity ?? 0 }}
            </div>
          </SCard>
          <SCard size="sm" :scrollable="false">
            <div class="muted">平均响应延迟</div>
            <div class="metric-value"><span class="mini-dot" />{{ telemetry.avgLatencyMs }} ms</div>
            <div class="muted">Unix Socket / Named Pipe 毫秒级</div>
          </SCard>
          <SCard size="sm" :scrollable="false">
            <div class="muted">累计节省上下文</div>
            <div class="metric-value" :title="`~${telemetry.totalTokensSaved.toLocaleString()} Tokens`">~{{ formatTokens(telemetry.totalTokensSaved) }} Tokens</div>
            <div class="muted">极简纯文本压缩拦截冗长日志</div>
          </SCard>
          <SCard size="sm" :scrollable="false">
            <div class="muted">当前验收状态</div>
            <div class="metric-value">
              <span class="mini-dot" :class="{ muted: !telemetry.acceptanceReady }" />
              {{ telemetry.acceptanceReady ? '可验收 (0E)' : `${health?.summary.errorCount ?? 0} 个项目错误` }}
            </div>
            <div class="muted">死循环告警：{{ telemetry.loopAlerts.length }} 项</div>
          </SCard>
        </div>

        <SCard size="sm" :scrollable="false" :header-props="{ class: 'panel-heading' }" v-if="telemetry?.convergenceHistory.length">
          <template #header>
            <div>
              <h2 class="panel-title">错误收敛趋势</h2>
              <div class="muted">越往右越新；柱体回落至淡绿底线表示本轮报错已清零</div>
            </div>
          </template>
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
        </SCard>

        <SCard size="sm" :scrollable="false" :header-props="{ class: 'panel-heading' }">
          <template #header>
            <div>
              <h2 class="panel-title">实时调用轨迹（Agent Activity Feed）</h2>
              <div class="muted">透明查看 Codex 与反重力刚才用了什么工具、查了哪些文件、效果如何</div>
            </div>
            <SButton color="primary" variant="soft" size="sm" @click="pollLiveCockpit">刷新轨迹</SButton>
          </template>
          <SEmpty v-if="!telemetry?.recentEvents.length" size="sm" description="等待 Codex / Antigravity 触发首次工具调用..." />
          <STable v-else
            :data="telemetry.recentEvents"
            :columns="activityColumns"
            :row-key="(row) => row.id"
            :content-props="{ 'aria-label': '实时调用轨迹' }"
            :ui="{ scroll: 'table-scroll' }"
            size="sm"
            bordered
            rounded
          >
            <template #timestamp="{ row: ev }">
              <span class="mono muted">{{ formatTime(ev.timestamp) }}</span>
            </template>
            <template #caller="{ row: ev }">
              <STag :color="ev.caller === 'codex' || ev.caller === 'antigravity' ? 'primary' : 'accent'" variant="soft" size="sm">{{ ev.caller }}</STag>
            </template>
            <template #tool="{ row: ev }">
              <span class="mono muted">{{ ev.tool }}</span>
            </template>
            <template #files="{ row: ev }">
              <span class="mono muted table-file"
                :title="ev.files.length ? ev.files.join(', ') : (ev.note || '全项目')">{{ ev.files.length ? ev.files.join(', ') : (ev.note || '全项目') }}</span>
            </template>
            <template #durationMs="{ row: ev }">
              <span class="mono">{{ ev.durationMs }}ms</span>
            </template>
            <template #status="{ row: ev }">
              <STag :color="ev.status === 'ok' ? 'primary' : 'accent'" variant="soft" size="sm">
                  {{ ev.errorCount === 0 ? '0E 通过' : `${ev.errorCount}E ${ev.warningCount}W` }}
                </STag>
            </template>
            <template #estimatedTokensSaved="{ row: ev }">
              <span class="mono muted">-{{ ev.estimatedTokensSaved }}t</span>
            </template>
          </STable>
        </SCard>
      </section>

      <section v-else-if="activeTab === 'toolchain'" class="page-content">
        <SCard size="sm" :scrollable="false" :header-props="{ class: 'panel-heading' }">
          <template #header>
            <div>
              <h2 class="panel-title">影子构建与开发服务</h2>
              <div class="muted">在隔离影子目录中试跑项目 build / dev 并收集日志（零污染宿主仓库）；需先连接守护进程。</div>
            </div>
            <div class="inline-group">
              <SButton variant="pure" size="xs" title="在影子隔离环境执行项目构建检查" :disabled="!health || engineBusy" @click="runEngine('run_shadow_build')">构建</SButton>
              <SButton variant="pure" size="xs" title="在影子隔离环境启动项目 dev 服务" :disabled="!health || engineBusy" @click="runEngine('start_shadow_dev')">启动开发服务</SButton>
              <SButton variant="pure" size="xs" title="查看影子构建与开发服务运行日志" :disabled="!health || engineBusy" @click="runEngine('get_runtime_logs')">查看日志</SButton>
              <SButton variant="pure" size="xs" title="停止当前影子开发服务" :disabled="!health || engineBusy" @click="requestConfirm({ title: '停止开发服务？', message: '该项目的开发服务器及子进程将结束。', confirmLabel: '停止', onConfirm: () => runEngine('stop_shadow_dev') })">停止开发服务</SButton>
            </div>
          </template>
          <p v-if="engineBusy" role="status">正在执行…</p>
          <pre v-if="engineOutput" class="code-block engine-output">{{ engineOutput }}</pre>
        </SCard>
        <SCard size="sm" :scrollable="false" :header-props="{ class: 'panel-heading' }">
          <template #header>
            <div>
              <h2 class="panel-title">影子守护进程（shadow-daemon）控制台</h2>
              <div class="muted">
                {{ health ? `运行中 · PID ${health.pid} · Socket ${health.socketPath}` : '尚未连接守护进程；选择真实项目目录后点击右侧按钮启动。' }}
              </div>
            </div>
            <div class="inline-group">
              <STag :color="health ? 'primary' : 'accent'" variant="soft" size="sm">{{ health ? '已就绪' : '未连接' }}</STag>
              <SButton color="primary" size="xs" :disabled="loading || !projectRoot.trim()" @click="connectAndStart">
                {{ loading ? '启动中...' : health ? '重新同步' : '启动守护进程' }}
              </SButton>
              <SButton v-if="health" variant="pure" size="xs" @click="runLintNow">增量 Lint</SButton>
              <SButton v-if="health" variant="pure" size="xs" @click="requestConfirm({ title: '停止守护进程？', message: '将停止当前项目或工作区的后台守护进程。', confirmLabel: '停止', onConfirm: stopCurrentDaemon })">停止</SButton>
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
          <SCard size="sm" :scrollable="false">
            <div class="muted">快通道 Lint</div>
            <div class="metric-value"><span class="mini-dot" />{{ health.engines.lint.name }}</div>
            <div class="muted">{{ health.engines.lint.status }}</div>
          </SCard>
          <SCard size="sm" :scrollable="false">
            <div class="muted">热通道 Typecheck</div>
            <div class="metric-value"><span class="mini-dot" />{{ health.engines.typecheck.name }}</div>
            <div class="muted">{{ health.engines.typecheck.detail ?? health.engines.typecheck.status }}</div>
          </SCard>
          <SCard size="sm" :scrollable="false">
            <div class="muted">诊断汇总</div>
            <div class="metric-value">{{ health.summary.errorCount }} 错误 · {{ health.summary.warningCount }} 警告</div>
            <div class="muted">涉及 {{ health.summary.totalFiles }} 个文件</div>
          </SCard>
          <SCard size="sm" :scrollable="false">
            <div class="muted">影子工作区</div>
            <div class="metric-value mono">{{ health.projectHash }}</div>
            <div class="muted">关窗自动最小化到托盘</div>
          </SCard>
        </div>

        <SCard size="sm" :scrollable="false" :header-props="{ class: 'panel-heading' }">
          <template #header>
            <div>
              <h2 class="panel-title">极简诊断输出</h2>
              <div class="muted">与 MCP 及 Rust shadow-check 喂给 AI 的内容完全一致</div>
            </div>

          </template>
          <pre class="code-block">{{ diagResult?.compactText ?? '点击右上角「一键启动并连接」开始监听。' }}</pre>
        </SCard>
      </section>

      <section v-else-if="activeTab === 'workspaces'" class="page-content">
        <SAlert
          color="primary"
          variant="soft"

          title="多工作区目录配置中心（按项目隔离 · 支持同一工作区绑定多个本地仓库）"
          description="点击「+ 新建工作区」添加本地项目目录；支持为同一工作区添加多个关联代码文件夹并指定「主要」目录，切换激活工作区时自动同步守护进程。飞书连接与外部来源链接配置已移至「接入 → 插件与任务包」。"
        />

        <div class="split-workbench">
          <SCard size="sm" :scrollable="false" :header-props="{ class: 'panel-heading' }">
            <template #header>
              <h2 class="panel-title">工作区列表 ({{ workspaces.length }})</h2>
              <SButton color="primary" size="xs" @click="handlePickWorkspaceDir">+ 新建工作区</SButton>
            </template>
            <SEmpty
              v-if="workspaces.length === 0"
              size="sm"
              description="尚未添加本地工作区，点击右上角「+ 新建工作区」接入你的第一个真实项目"
            />
            <SList v-else size="sm" class="record-list">
              <SListItem v-for="ws in workspaces" :key="ws.id">
                <div class="record-row">
                  <SButton
                    size="sm"
                    :color="selectedWorkspace?.id === ws.id ? 'primary' : 'accent'"
                    :variant="selectedWorkspace?.id === ws.id ? 'soft' : 'pure'"
                    :aria-pressed="selectedWorkspace?.id === ws.id"
                    @click="selectedWorkspaceId = ws.id"
                  >{{ ws.name }}</SButton>
                  <STag :color="isWorkspaceActive(ws) ? 'primary' : 'accent'" variant="soft" size="sm">
                    {{ isWorkspaceActive(ws) ? '当前激活' : `${workspaceFolders(ws).length} 文件夹 · ${ws.sources.length} 链接` }}
                  </STag>
                </div>
                <div class="record-row">
                  <span class="muted mono" :title="ws.path">{{ ws.path }}</span>
                  <div class="inline-group">
                    <SButton v-if="!isWorkspaceActive(ws)" variant="pure" size="xs" @click="activateWorkspace(ws)">设为当前</SButton>
                    <SButton variant="pure" size="xs" @click="handleDeleteWorkspace(ws.id)">移除</SButton>
                  </div>
                </div>
              </SListItem>
            </SList>
          </SCard>

          <div v-if="selectedWorkspace" style="display: flex; flex-direction: column; gap: 12px">
            <SCard size="sm" :scrollable="false" :header-props="{ class: 'panel-heading' }">
              <template #header>
                <div>
                  <h2 class="panel-title">项目设置 · {{ selectedWorkspace.name }}</h2>
                  <div class="muted">支持同一工作区绑定多个本地代码文件夹，并指定其中一个为「主要」目录</div>
                </div>
              </template>

              <div class="inline-group" style="gap: 8px; margin-bottom: 14px">
                <span class="muted" style="flex-shrink: 0">项目名称</span>
                <SInput
                  v-model="workspaceNameDraft"
                  size="sm"
                  style="flex: 1"
                  placeholder="输入工作区项目名称（如：众讯OA）"
                  @keyup.enter="handleSaveWorkspaceName"
                  @blur="handleSaveWorkspaceName"
                />
                <SButton variant="pure" size="sm" @click="handleSaveWorkspaceName">保存名称</SButton>
              </div>

              <div class="panel-heading" style="margin-bottom: 8px">
                <h2 class="panel-title" style="font-size: 13px">源文件夹 ({{ workspaceFolders(selectedWorkspace).length }})</h2>
                <SButton color="primary" size="xs" @click="handleAddWorkspaceFolder">+ 添加文件夹</SButton>
              </div>

              <div style="display: flex; flex-direction: column; gap: 6px">
                <SList size="sm" class="record-list">
                  <SListItem
                    v-for="folder in workspaceFolders(selectedWorkspace)"
                    :key="folder"
                    style="padding: 8px 12px"
                  >
                    <div class="record-row">
                      <div style="flex: 1; min-width: 0">
                        <div class="inline-group">
                          <strong>{{ folderBasename(folder) }}</strong>
                          <STag v-if="folder === selectedWorkspace.path" color="primary" variant="soft" size="sm">主要</STag>
                          <STag v-if="projectRoot.trim() === folder" color="accent" variant="soft" size="sm">当前连接</STag>
                          <STag :color="folderHealthMap[folder] ? 'primary' : 'accent'" variant="soft" size="sm">
                            {{ folderHealthMap[folder] ? `守护中 · PID ${folderHealthMap[folder]!.pid}` : '未启动' }}
                          </STag>
                        </div>
                        <div class="muted mono" style="word-break: break-all">{{ folder }}</div>
                      </div>
                      <div class="inline-group" style="flex-shrink: 0">
                        <SButton
                          v-if="folder !== selectedWorkspace.path"
                          variant="pure"
                          size="xs"
                          @click="handleSetPrimaryFolder(folder)"
                        >
                          设为主要
                        </SButton>
                        <SButton
                          v-if="workspaceFolders(selectedWorkspace).length > 1"
                          variant="pure"
                          size="xs"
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

          <SCard size="sm" :scrollable="false" :header-props="{ class: 'panel-heading' }" v-else>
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
        <SAlert
          color="primary"
          variant="soft"

          title="工作区待办队列 · 独立 Tiptap 富文本弹窗录入（0 污染宿主仓库）"
          description="支持富文本排版、草稿自动保存与剪贴板直接贴图；图片按 SHA-256 去重存入影子缓存 assets-pool/，Harness 调 list_todos 即可看图处理。"
        />

        <SCard size="sm" :scrollable="false" :header-props="{ class: 'panel-heading' }">
          <template #header>
            <div class="inline-group" style="flex-wrap: wrap">
              <SButton color="primary" size="sm" @click="openCreateTodoModal">+ 新增待办</SButton>
              <SButton v-if="hasTodoDraft" color="primary" variant="soft" size="sm" @click="openCreateTodoModal">继续草稿</SButton>
              <SButton :color="todoFilter === 'all' ? 'primary' : 'accent'" :variant="todoFilter === 'all' ? 'solid' : 'pure'" size="sm" @click="todoFilter = 'all'">全部 ({{ todos.length }})</SButton>
              <SButton :color="todoFilter === 'pending' ? 'primary' : 'accent'" :variant="todoFilter === 'pending' ? 'solid' : 'pure'" size="sm" @click="todoFilter = 'pending'">待处理 ({{ pendingTodoCount }})</SButton>
              <SButton :color="todoFilter === 'done' ? 'primary' : 'accent'" :variant="todoFilter === 'done' ? 'solid' : 'pure'" size="sm" @click="todoFilter = 'done'">已完成</SButton>
            </div>
            <SInput v-model="todoSearch" size="sm" style="width: 220px; flex-shrink: 0" placeholder="搜索待办..." clearable />
          </template>

          <SEmpty v-if="filteredTodos.length === 0" size="sm" description="当前筛选条件下暂无待办，点左上角「+ 新增待办」录入" />
          <SList size="sm" class="record-list">
            <SListItem v-for="t in filteredTodos" :key="t.id">
              <div class="record-row">
                <SCheckbox
                  :model-value="t.status === 'done'"
                  :control-props="{ 'aria-label': t.title + ' 已完成' }"
                  color="primary"
                  size="sm"
                  @update:model-value="handleToggleTodoStatus(t)"
                />
                <div style="flex: 1; min-width: 0">
                  <div class="inline-group" :style="t.status === 'done' ? 'text-decoration: line-through; opacity: .55' : ''">
                    <code>{{ t.id }}</code>
                    <STag v-if="t.priority === 'high'" color="primary" variant="soft" size="sm">P1 高优</STag>
                    <strong>{{ t.title }}</strong>
                  </div>
                  <div v-if="t.contentHtml" class="todo-rich-body" v-html="t.contentHtml" />
                  <div v-else-if="t.note" class="todo-rich-body">{{ t.note }}</div>
                  <div v-if="t.attachments && t.attachments.length > 0" class="attachment-list">
                    <div v-for="att in t.attachments" :key="att.id" class="attachment-item">
                      <SButton
                        v-if="att.previewUrl"
                        variant="outline"
                        class="attachment-preview"
                        :aria-label="'预览 ' + att.name"
                        @click="lightboxSrc = att.previewUrl"
                      >
                        <img :src="att.previewUrl" alt="" />
                      </SButton>
                      <STag v-else variant="soft" :title="att.path">{{ att.name }}</STag>
                    </div>
                  </div>
                </div>
                <div class="inline-group">
                  <SButton variant="pure" size="xs" @click="openEditTodoModal(t)">编辑</SButton>
                  <SButton variant="pure" size="xs" @click="handleDeleteTodo(t.id)">删除</SButton>
                </div>
              </div>
            </SListItem>
          </SList>
        </SCard>

        <TodoComposerModal
          :open="todoModalOpen"
          :editing-todo="editingTodo"
          :draft-key="todoDraftKey"
          @close="todoModalOpen = false"
          @submit="handleTodoModalSubmit"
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
        <SAlert
          color="primary"
          variant="soft"

          title="插件底座与任务包归档中心（飞书 / 蓝湖 / MasterGo）"
          description="统一管理飞书应用连接与各工作区的外部来源链接；自动发现随包内置与用户扩展插件，将外部表格或设计稿清洗为极简任务包并派发给 Codex / 反重力。"
        />

        <SCard size="sm" :scrollable="false">
          <div class="inline-group" style="justify-content: space-between; flex-wrap: wrap; gap: 10px">
            <div class="inline-group" style="flex-wrap: wrap; gap: 8px">
              <STag :color="feishuSession.loggedIn ? 'primary' : 'accent'" variant="soft" size="sm">
                {{
                  feishuSession.loggedIn
                    ? `飞书已连接 · ${feishuSession.userName || '已授权'}${feishuSession.appId ? ` (${feishuSession.appId})` : ''}`
                    : '飞书未授权'
                }}
              </STag>
              <span class="muted">自动复用本地 lark-cli 登录态（支持扫码授权与自动续期），无需手动填写 App ID / App Secret。</span>
            </div>
            <div class="inline-group">
              <SButton
                :color="feishuSession.loggedIn ? 'accent' : 'primary'"
                :variant="feishuSession.loggedIn ? 'outline' : 'solid'"
                size="xs"
                :disabled="feishuLoggingIn"
                @click="handleStartFeishuQr"
              >
                {{ feishuLoggingIn ? '等待扫码授权中...' : (feishuSession.loggedIn ? '重新扫码授权' : '飞书扫码授权') }}
              </SButton>
              <SButton v-if="feishuSession.loggedIn" variant="pure" size="xs" @click="handleLogoutFeishu">退出飞书登录</SButton>
            </div>
          </div>
        </SCard>

        <SCard size="sm" :scrollable="false" :header-props="{ class: 'panel-heading', style: 'flex-wrap: wrap; gap: 10px' }">
          <template #header>
            <div class="inline-group" style="flex-wrap: wrap; gap: 10px">
              <div>
                <h2 class="panel-title">工作区可用来源 ({{ selectedWorkspace?.sources.length ?? 0 }})</h2>
                <div v-if="selectedWorkspace" class="muted mono">{{ selectedWorkspace.path }}</div>
              </div>
              <SSelect
                v-if="workspaces.length > 0"
                v-model="selectedWorkspaceId"
                :items="pluginWorkspaceSelectItems"
                size="sm"
                style="min-width: 180px"
                @update:model-value="refreshPluginsAndTasks"
              />
            </div>
            <SButton
              v-if="selectedWorkspace"
              color="primary"
              size="xs"
              @click="openNewSourceForm"
            >+ 添加链接</SButton>
          </template>

          <SEmpty
            v-if="!selectedWorkspace"
            size="sm"
            description="尚未添加本地工作区，请先前往「工作区 → 工作区配置」新建工作区后再配置飞书表格 / 原型链接。"
          />
          <template v-else>
            <div class="inline-group" style="margin-bottom: 10px; flex-wrap: wrap">
              <SButton :color="sourceKindFilter === 'all' ? 'primary' : 'accent'" :variant="sourceKindFilter === 'all' ? 'solid' : 'outline'" size="xs" @click="sourceKindFilter = 'all'">全部 ({{ selectedWorkspace.sources.length }})</SButton>
              <SButton :color="sourceKindFilter === 'feishu-table' ? 'primary' : 'accent'" :variant="sourceKindFilter === 'feishu-table' ? 'solid' : 'outline'" size="xs" @click="sourceKindFilter = 'feishu-table'">飞书表格</SButton>
              <SButton :color="sourceKindFilter === 'lanhu' ? 'primary' : 'accent'" :variant="sourceKindFilter === 'lanhu' ? 'solid' : 'outline'" size="xs" @click="sourceKindFilter = 'lanhu'">蓝湖原型</SButton>
              <SButton :color="sourceKindFilter === 'mastergo' ? 'primary' : 'accent'" :variant="sourceKindFilter === 'mastergo' ? 'solid' : 'outline'" size="xs" @click="sourceKindFilter = 'mastergo'">MasterGo</SButton>
            </div>

            <SCard size="sm" :scrollable="false" v-if="sourceFormOpen">
              <div class="inline-group" style="flex-wrap: wrap; gap: 8px; margin-bottom: 8px">
                <SSelect
                  v-model="sourceDraft.kind"
                  :items="sourceKindOptions"
                  size="sm"
                  style="min-width: 160px"
                  @update:model-value="sourceDraft.pluginId = defaultPluginForKind(sourceDraft.kind)"
                />
                <SInput v-model="sourceDraft.label" size="sm" style="flex: 1; min-width: 140px" placeholder="链接名称（如：2.4.0 结算页原型）" />
                <SInput v-model="sourceDraft.releaseVersion" size="sm" style="width: 130px" placeholder="版本号备注 (v2.4.0)" />
                <SInput v-model="sourceDraft.alias" size="sm" style="width: 140px" placeholder="短别名 (lanhu-240)" />
              </div>
              <div class="inline-group" style="flex-wrap: wrap; gap: 8px">
                <SInput v-model="sourceDraft.url" size="sm" style="flex: 1; min-width: 240px" placeholder="粘贴飞书表格 / 蓝湖项目 / MasterGo 页面完整链接..." />
                <SButton color="primary" size="xs" @click="handleSaveSource">保存链接</SButton>
                <SButton variant="pure" size="xs" @click="sourceFormOpen = false">取消</SButton>
              </div>
            </SCard>

            <SEmpty v-if="filteredWorkspaceSources.length === 0" size="sm" description="该工作区下暂无对应链接，点右上角「+ 添加链接」录入" />
            <SList size="sm" class="record-list">
              <SListItem v-for="src in filteredWorkspaceSources" :key="src.alias">
                <div class="record-row">
                  <div style="flex: 1; min-width: 0">
                    <div class="inline-group">
                      <STag color="primary" variant="soft" size="sm">{{ sourceKindLabel(src.kind) }}</STag>
                      <STag color="accent" variant="soft" size="sm">{{ src.releaseVersion }}</STag>
                      <strong>{{ src.label }}</strong>
                      <code>{{ src.alias }}</code>
                    </div>
                    <div class="todo-rich-body" style="word-break: break-all">{{ src.url }}</div>
                  </div>
                  <div class="inline-group">
                    <SButton
                      v-if="src.kind === 'feishu-table'"
                      color="primary"
                      variant="soft"
                      size="xs"
                      :disabled="Boolean(pullingFeishuSource)"
                      @click="handlePullFeishuSource(src)"
                    >{{ pullingFeishuSource === src.alias ? '正在拉取…' : '拉取表格' }}</SButton>
                    <SButton variant="pure" size="xs" @click="openEditSourceForm(src)">编辑</SButton>
                    <SButton variant="pure" size="xs" @click="handleDeleteSource(src.alias)">删除</SButton>
                  </div>
                </div>
              </SListItem>
            </SList>
          </template>
        </SCard>

        <SCard size="sm" :scrollable="false" :header-props="{ class: 'panel-heading' }">
          <template #header>
            <div>
              <h2 class="panel-title">已发现插件 ({{ externalPlugins.length }})</h2>
              <div class="muted">内置飞书表格模块随安装包自动加载，更多插件可放入 ~/.config/quiteer-loom/plugins/</div>
            </div>
            <SButton variant="pure" size="xs" @click="refreshPluginsAndTasks">刷新插件与任务包</SButton>
          </template>
          <SEmpty v-if="externalPlugins.length === 0" size="sm" description="暂未发现外部插件，点击右上角刷新或完成上方飞书扫码授权后拉取任务" />
          <SList size="sm" class="record-list">
            <SListItem v-for="plg in externalPlugins" :key="plg.id">
              <div class="record-row">
                <div style="flex: 1; min-width: 0">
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
          <SCard size="sm" :scrollable="false" :header-props="{ class: 'panel-heading' }">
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

          <SCard size="sm" :scrollable="false">
            <SEmpty v-if="!selectedTask" size="sm" description="选择左侧任务包查看清洗后的条目详情与分块派发指令" />
            <template v-else>
              <div class="panel-heading">
                <div>
                  <h2 class="panel-title">{{ selectedTask.title || selectedTask.taskId }} (v{{ selectedTask.version }})</h2>
                  <div class="muted">共 {{ parsedTaskRows.length }} 条 · 累计占用 {{ formatBytes(selectedTask.totalSizeBytes) }}</div>
                </div>
                <div class="inline-group">
                  <SButton variant="pure" size="xs" @click="autoChunkRows">智能勾选 3 条</SButton>
                  <SButton color="primary" size="xs" :disabled="selectedChunkIds.length === 0" @click="copyBatchDispatch">
                    复制派发指令 ({{ selectedChunkIds.length }})
                  </SButton>
                  <SButton variant="pure" size="xs" @click="handleVersionAction(selectedTask.versions.find((v) => v.version === selectedTask?.version)?.pinned ? 'unpin' : 'pin')">
                    {{ selectedTask.versions.find((v) => v.version === selectedTask?.version)?.pinned ? '取消固定' : '固定版本' }}
                  </SButton>
                  <SButton variant="pure" size="xs" @click="requestPruneTaskVersions">清理旧版</SButton>
                </div>
              </div>
              <div class="inline-group" style="margin-bottom: 10px; justify-content: space-between; flex-wrap: wrap; gap: 8px">
                <div class="inline-group">
                  <SButton :color="taskViewMode === 'grid' ? 'primary' : 'accent'" :variant="taskViewMode === 'grid' ? 'solid' : 'outline'" size="xs" @click="taskViewMode = 'grid'">卡片</SButton>
                  <SButton :color="taskViewMode === 'list' ? 'primary' : 'accent'" :variant="taskViewMode === 'list' ? 'solid' : 'outline'" size="xs" @click="taskViewMode = 'list'">列表</SButton>
                  <SButton :color="taskViewMode === 'raw' ? 'primary' : 'accent'" :variant="taskViewMode === 'raw' ? 'solid' : 'outline'" size="xs" @click="taskViewMode = 'raw'">纯文本</SButton>
                </div>
                <SInput v-model="taskSearch" size="sm" style="max-width: 220px" placeholder="筛选任务条目..." clearable />
              </div>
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
        <SCard size="sm" :scrollable="false" :header-props="{ class: 'panel-heading' }">
          <template #header>
            <div>
              <h2 class="panel-title">端口与进程雷达 ({{ filteredPorts.length }} / {{ ports.length }})</h2>
              <div class="muted">自动识别进程名与用途，默认隐藏 Windows 系统端口，避免误杀关键系统服务。</div>
            </div>
            <SButton color="primary" size="xs" @click="refreshPorts">重新扫描端口</SButton>
          </template>
          <div class="inline-group" style="justify-content: space-between; flex-wrap: wrap; gap: 8px; margin-bottom: 12px">
            <SSegment
              :model-value="portFilterMode"
              :items="[{ value: 'dev', label: '仅开发进程' }, { value: 'all', label: `全部 (${ports.length})` }]"
              size="sm"
              @update:model-value="(val) => (portFilterMode = val as 'dev' | 'all')"
            />
            <SInput
              v-model="portSearch"
              size="sm"
              style="width: 240px; flex-shrink: 0"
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
              <div class="inline-group" style="gap: 6px; flex-wrap: wrap">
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
                  size="xs"
                  @click="requestConfirm({ title: `终止进程 ${p.command} (PID ${p.pid})？`, message: `将释放端口 :${p.port} 并结束对应进程。`, confirmLabel: '确认终止', danger: true, onConfirm: () => handleKillPid(p.pid) })"
                >
                  释放端口
                </SButton>
            </template>
          </STable>
        </SCard>
      </section>

      <section v-else-if="activeTab === 'skills-hub'" class="page-content">
        <SCard size="sm" :scrollable="false" :header-props="{ class: 'panel-heading' }">
          <template #header>
            <div>
              <h2 class="panel-title">精选 Skills 与 Token 预算监控</h2>
              <div class="muted">
                常驻上下文估算：<strong>{{ skillBudget.alwaysOn }} Tokens</strong>（建议 ≤ 900） · 峰值触发：{{ skillBudget.peakTrigger }} Tokens
              </div>
            </div>
            <div class="inline-group">
              <SButton :color="skillGlobalScope ? 'primary' : 'accent'" :variant="skillGlobalScope ? 'solid' : 'outline'" size="xs" @click="skillGlobalScope = true">全局安装（零侵入）</SButton>
              <SButton :color="!skillGlobalScope ? 'primary' : 'accent'" :variant="!skillGlobalScope ? 'solid' : 'outline'" size="xs" @click="skillGlobalScope = false">安装到项目影子目录</SButton>
              <SButton variant="pure" size="xs" @click="refreshInstalledSkills">刷新已装</SButton>
            </div>
          </template>
        </SCard>

        <div class="tiles-grid">
          <SCard size="sm" :scrollable="false" :header-props="{ class: 'panel-heading', style: 'flex-wrap: nowrap; align-items: flex-start; gap: 8px' }" v-for="skill in CURATED_SKILLS" :key="skill.id">
            <template #header>
              <div style="min-width: 0; flex: 1">
                <h2 class="panel-title">{{ skill.name }}</h2>
                <div class="muted mono" style="white-space: nowrap; overflow: hidden; text-overflow: ellipsis" :title="skill.source">{{ skill.source }}</div>
              </div>
              <div class="inline-group" style="flex-shrink: 0; gap: 6px">
                <STag :color="findInstalledSkill(skill.id, skill.skillFlag) ? 'primary' : 'accent'" variant="soft" size="sm">
                  {{ findInstalledSkill(skill.id, skill.skillFlag) ? '已安装' : skill.trustBadge }}
                </STag>
                <SButton
                  v-if="findInstalledSkill(skill.id, skill.skillFlag)"
                  variant="pure"
                  size="xs"
                  style="padding: 4px 6px"
                  title="卸载此 Skill"
                  aria-label="卸载此 Skill"
                  @click="handleUninstallSkill(skill, findInstalledSkill(skill.id, skill.skillFlag)!.name)"
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                    <polyline points="3 6 5 6 21 6" />
                    <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
                    <path d="M10 11v6" />
                    <path d="M14 11v6" />
                    <path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" />
                  </svg>
                </SButton>
                <SButton
                  v-else
                  variant="pure"
                  size="xs"
                  style="padding: 4px 6px"
                  :disabled="isInstallingSkill(skill.id)"
                  :title="isInstallingSkill(skill.id) ? '安装中...' : '安装此 Skill'"
                  aria-label="安装此 Skill"
                  @click="handleInstallSkill(skill)"
                >
                  <svg v-if="!isInstallingSkill(skill.id)" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                    <polyline points="7 10 12 15 17 10" />
                    <line x1="12" y1="15" x2="12" y2="3" />
                  </svg>
                  <span v-else style="font-size: 11px; line-height: 1">...</span>
                </SButton>
              </div>
            </template>
            <p class="summary" style="margin: 6px 0 10px">{{ skill.description }}</p>
            <div class="muted">{{ skill.author }} · 占用 {{ skill.tokenFootprint }}</div>
          </SCard>
        </div>

        <SCard size="sm" :scrollable="false" :header-props="{ class: 'panel-heading' }">
          <template #header>
            <h2 class="panel-title">本机已安装 Skills ({{ installedSkills.length }})</h2>
          </template>
          <SEmpty v-if="installedSkills.length === 0" size="sm" description="暂未检测到已安装的 Skills，可从上方白名单一键安装" />
          <SList size="sm" class="record-list">
            <SListItem v-for="s in installedSkills" :key="s.name">
              <div class="record-row">
                <div style="flex: 1; min-width: 0">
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
        <SCard size="sm" :scrollable="false" :header-props="{ class: 'panel-heading' }">
          <template #header>
            <div>
              <h2 class="panel-title">零侵入 Git 改前安全快照（refs/quiteer-snapshots/*）</h2>
              <div class="muted">在 AI 批量改代码前一键存盘，不产生多余 commit、不污染 git status 与分支历史。</div>
            </div>
            <SButton variant="pure" size="xs" @click="refreshGitSafety">刷新快照与 Worktree</SButton>
          </template>
          <div class="inline-group" style="gap: 8px; flex-wrap: wrap">
            <SInput v-model="snapshotLabel" size="sm" style="max-width: 280px" placeholder="快照标签（如 before-refactor）" clearable />
            <SButton color="primary" size="xs" :disabled="!projectRoot.trim()" @click="handleCreateSnapshot">
              立即打安全快照
            </SButton>
          </div>
        </SCard>

        <div class="split-workbench">
          <SCard size="sm" :scrollable="false" :header-props="{ class: 'panel-heading' }">
            <template #header>
              <h2 class="panel-title">历史安全快照 ({{ snapshots.length }})</h2>
            </template>
            <SEmpty
              v-if="snapshots.length === 0"
              size="sm"
              :description="projectRoot.trim() ? '当前仓库暂无安全快照，点击上方「立即打安全快照」创建' : '请先在顶部选择本地 Git 仓库目录'"
            />
            <SList size="sm" class="record-list">
              <SListItem v-for="snap in snapshots" :key="snap.refName">
                <div class="record-row">
                  <div style="flex: 1; min-width: 0">
                    <div class="inline-group">
                      <STag color="primary" variant="soft" size="sm" class="mono">{{ snap.sha.slice(0, 8) }}</STag>
                      <strong>{{ snap.label }}</strong>
                    </div>
                    <div class="todo-rich-body mono">{{ snap.refName }}</div>
                  </div>
                  <SButton
                    variant="pure"
                    size="xs"
                    @click="copyText('snap-' + snap.sha, `git checkout ${snap.sha} -- .`, '回滚命令')"
                  >
                    复制回滚命令
                  </SButton>
                </div>
              </SListItem>
            </SList>
          </SCard>

          <SCard size="sm" :scrollable="false" :header-props="{ class: 'panel-heading' }">
            <template #header>
              <h2 class="panel-title">多分支 Git Worktree ({{ worktrees.length }})</h2>
            </template>
            <SEmpty
              v-if="worktrees.length === 0"
              size="sm"
              :description="projectRoot.trim() ? '未检测到额外 Worktree，或当前目录非 Git 仓库' : '请先在顶部选择本地 Git 仓库目录'"
            />
            <SList size="sm" class="record-list">
              <SListItem v-for="wt in worktrees" :key="wt.path">
                <div class="record-row">
                  <div style="flex: 1; min-width: 0">
                    <div class="inline-group">
                      <STag color="primary" variant="soft" size="sm">{{ wt.branch || 'detached' }}</STag>
                      <strong class="mono">{{ wt.path }}</strong>
                    </div>
                  </div>
                </div>
              </SListItem>
            </SList>
          </SCard>
        </div>
      </section>

      <section v-else-if="activeTab === 'setup'" class="page-content">
        <SAlert color="primary" variant="soft" title="一键接入 AI 工具">
          <ol class="setup-steps">
            <li>选择项目路径</li>
            <li>选择本机已安装的 AI 工具</li>
            <li>自动写入配置并保留 .bak 备份</li>
          </ol>
        </SAlert>

        <div class="agent-tabs">
          <SButton
            v-for="guide in agentGuides"
            :key="guide.id"
            :color="activeAgent === guide.id ? 'primary' : 'accent'"
            :variant="activeAgent === guide.id ? 'solid' : 'pure'"
            size="sm"
            @click="activeAgent = guide.id"
          >
            <span>{{ guide.name }}</span>
            <STag v-if="installedAgents[guide.id]" :color="activeAgent === guide.id ? 'accent' : 'primary'" variant="soft" size="sm">已安装</STag>
            <STag v-else color="accent" variant="soft" size="sm">{{ guide.tag }}</STag>
          </SButton>
        </div>

        <SCard size="sm" :scrollable="false" :header-props="{ class: 'panel-heading' }">
          <template #header>
            <div>
              <h2 class="panel-title">集成能力开关（默认全部开启，按需自由关闭）</h2>
              <div class="muted">关闭任意项后，下方生成的 4 端 MCP / Skill 配置会实时同步更新。</div>
            </div>
            <div class="inline-group">
              <STag color="primary" variant="soft" size="sm">{{ enabledIntegrationCount }} / {{ INTEGRATION_SWITCHES.length }} 已开启</STag>
              <SButton variant="pure" size="xs" @click="enableAllIntegrations">全部开启</SButton>
            </div>
          </template>
          <div class="tiles-grid">
            <SCard size="sm" :scrollable="false" v-for="item in INTEGRATION_SWITCHES" :key="item.key">
              <div class="switch-info">
                <div class="inline-group">
                  <strong>{{ item.label }}</strong>
                  <STag :color="integrationToggles[item.key] ? 'primary' : 'accent'" variant="soft" size="sm">{{ item.tag }}</STag>
                  <STag
                    v-if="!['includeChromeDevTools', 'includeModernWebGuidance', 'includeWindowsMcp', 'includeMacPeekaboo'].includes(item.key)"
                    color="success"
                    variant="soft"
                    size="xs"
                  >随包内置</STag>
                  <STag
                    v-else-if="item.key === 'includeWindowsMcp'"
                    :color="runtimePrereqs.uvx ? 'primary' : 'accent'"
                    variant="soft"
                    size="xs"
                  >{{ runtimePrereqs.uvx ? 'uvx 就绪' : '缺 uvx (需装 uv)' }}</STag>
                  <STag
                    v-else
                    :color="runtimePrereqs.npx ? 'primary' : 'accent'"
                    variant="soft"
                    size="xs"
                  >{{ runtimePrereqs.npx ? 'npx 就绪' : '缺 npx' }}</STag>
                </div>
                <div class="muted">{{ item.desc }}</div>
              </div>
              <SSwitch
                :model-value="integrationToggles[item.key]"
                size="sm"
                @update:model-value="toggleIntegration(item.key)"
              />
            </SCard>
          </div>
        </SCard>

        <SAlert
          color="primary"
          variant="soft"

          :title="`Tip · ${currentAgentGuide.tipTitle}`"
          :description="currentAgentGuide.tipBody"
        />

        <SCard size="sm" :scrollable="false" :header-props="{ class: 'panel-heading' }" v-for="block in currentAgentGuide.blocks" :key="block.key">
          <template #header>
            <div>
              <div class="inline-group">
                <span class="panel-title">{{ block.title }}</span>
                <STag color="accent" variant="soft" size="sm">{{ block.format }}</STag>
              </div>
              <div class="muted">{{ block.description }}</div>
            </div>
            <div class="inline-group">
              <SButton
                variant="pure"
                size="xs"
                class="mono"
                title="点击复制目标文件路径"
                @click="copyText(block.key + '-path', block.targetPath, block.targetPath)"
              >
                {{ block.targetPath }}
              </SButton>
              <SButton
                v-if="block.format !== 'CLI'"
                color="primary"
                size="xs"
                title="自动写入到目标配置文件，写入前先备份旧文件"
                @click="handleWriteConfig(block.targetPath, block.content)"
              >
                自动写入
              </SButton>
              <SButton
                color="primary"
                variant="soft"
                size="xs"
                @click="copyText(block.key, block.content, `${currentAgentGuide.name} ${block.format} 配置`)"
              >
                {{ copiedKey === block.key ? '已复制 ✓' : '复制' }}
              </SButton>
            </div>
          </template>
          <pre class="code-block">{{ block.content }}</pre>
        </SCard>
      </section>

      <section v-else class="page-content">
        <SCard size="sm" :scrollable="false" :header-props="{ class: 'panel-heading' }">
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

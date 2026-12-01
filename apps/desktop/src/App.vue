<script setup lang="ts">
import type { AgentTaskPacket, DaemonHealthResult, GetDiagnosticsResult, QuiteerPluginManifest, TaskPacketListItem, TelemetrySnapshot } from '@shadow/protocol';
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
  type TodoAttachmentItem,
  type TodoAttachmentUpload,
} from './composables/useShadowBridge';
import { buildAgentAdapterGuides, DEFAULT_AGENT_BUNDLE_OPTIONS, type AgentAdapterId } from './modules/agent-adapters';
import { runShadowEngine, type ShadowEngineAction } from './composables/useShadowBridge';
import { DESKTOP_MODULES } from './modules/registry';
import { CURATED_SKILLS, type CuratedSkillEntry } from './modules/skills-catalog';
import TodoComposerModal from './components/TodoComposerModal.vue';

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
const toastMessage = ref<string | null>(null);
let toastTimer: number | null = null;
let unlistenTray: (() => void) | null = null;
let unlistenDock: (() => void) | null = null;

const activeModule = computed(
  () => DESKTOP_MODULES.find((m) => m.id === activeTab.value) ?? DESKTOP_MODULES[0],
);
const navigation = [
  { title: '总览', tabs: [['overview', '总览'], ['cockpit', '托管驾驶舱']] },
  { title: '待办', tabs: [['todos', '待办']] },
  { title: '工作区', tabs: [['workspaces', '工作区配置'], ['git-safety', 'Git 安全']] },
  { title: '工具链', tabs: [['toolchain', '诊断与引擎'], ['port-radar', '端口与进程']] },
  { title: '接入', tabs: [['setup', 'AI 工具'], ['plugins-hub', '插件与任务包'], ['skills-hub', 'Skills']] },
];
const selectedGroup = computed(() => navigation.find(group => group.tabs.some(([id]) => id === activeTab.value)) ?? navigation[0]);
const engineOutput = ref('');
const engineBusy = ref(false);
watch(projectRoot, () => { engineOutput.value = ''; });
async function runEngine(action: ShadowEngineAction) {
  const project = projectRoot.value;
  engineBusy.value = true;
  try {
    const result = await runShadowEngine(project, action);
    if (project === projectRoot.value) engineOutput.value = result;
  } catch (err) {
    if (project === projectRoot.value) engineOutput.value = String(err);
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
const darkMode = ref(localStorage.getItem('quiteer-loom:theme') === 'dark');
function toggleDarkMode(): void {
  darkMode.value = !darkMode.value;
  document.documentElement.setAttribute('data-theme', darkMode.value ? 'dark' : 'light');
  localStorage.setItem('quiteer-loom:theme', darkMode.value ? 'dark' : 'light');
}
const selfCheck = ref<StartupSelfCheckResult | null>(null);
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
    diagResult.value = d;
    preflight.value = pf;
    telemetry.value = tel;
    lastErrorCount = h.summary.errorCount;
    await updateTrayStatus(
      `${h.summary.errorCount} 错误 · ${h.summary.warningCount} 警告 (${h.projectHash})`,
    );
    showToast('守护进程已就绪并同步诊断');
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
    await stopManagedDaemon(projectRoot.value);
    health.value = null;
    diagResult.value = null;
    await updateTrayStatus('已停止');
    showToast('已停止当前项目的后台守护进程');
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
    .map((p) => ({ ...p, meta: classifyPort(p) }))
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
async function handleStartFeishuQr(): Promise<void> {
  feishuLoggingIn.value = true;
  try {
    feishuSession.value = await startRealFeishuQrLogin();
    feishuQrModalOpen.value = false;
    showToast(`飞书扫码登录成功：${feishuSession.value.userName ?? '已授权'}（登录态已保存并自动续期）`);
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
  () => workspaces.value.find((w) => w.id === selectedWorkspaceId.value) ?? workspaces.value[0],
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

async function refreshTodos(): Promise<void> {
  hasTodoDraft.value = Boolean(localStorage.getItem(todoDraftKey.value));
  if (!projectRoot.value.trim()) {
    todos.value = [];
    return;
  }
  const list = await queryWorkspaceTodos(projectRoot.value);
  todos.value = list;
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

const cameFromOverview = ref(false);
const showWorkspaceTopbar = computed(() =>
  ['overview', 'cockpit', 'toolchain', 'git-safety'].includes(activeTab.value),
);

function switchTab(id: string, fromOverview = false): void {
  cameFromOverview.value = id !== 'overview' && fromOverview;
  activeTab.value = id;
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
  if (!health.value) return;
  try {
    const [h, tel] = await Promise.all([
      queryDaemonHealth(projectRoot.value),
      queryTelemetry(projectRoot.value),
    ]);
    health.value = h;
    telemetry.value = tel;
    await updateTrayStatus(
      `${h.summary.errorCount} 错误 · 省 ${tel.totalTokensSaved} Tokens`,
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
  }
}

onUnmounted(() => {
  unlistenTray?.();
  unlistenDock?.();
  if (pollTimer !== null) window.clearInterval(pollTimer);
});
</script>

<template>
  <div class="shell" :class="{ 'shell-popout': Boolean(popoutModuleId) }">
    <aside v-if="!popoutModuleId" class="sidebar">
      <div class="brand">
        <svg class="brand-logo" viewBox="0 0 40 40" aria-label="Quiteer Loom Logo">
          <rect width="40" height="40" rx="10" fill="#F4F6F5" stroke="#E5E8E6" />
          <circle cx="21.5" cy="20.5" r="9.5" fill="none" stroke="#B7E1C8" stroke-width="3.6" />
          <line x1="25" y1="24" x2="31" y2="30" stroke="#2F855A" stroke-width="3.6" stroke-linecap="round" />
          <circle cx="19" cy="18.5" r="9.5" fill="none" stroke="#141715" stroke-width="3.6" />
          <line x1="22.5" y1="22" x2="28.5" y2="28" stroke="#141715" stroke-width="3.6" stroke-linecap="round" />
        </svg>
        <div>
          <div class="brand-title">Quiteer Loom</div>
          <div class="brand-sub">
            <span class="mini-dot" :class="{ muted: !health }" />
            {{ isTauriRuntime() ? 'Desktop · 托盘常驻' : 'UI Preview' }}
          </div>
        </div>
      </div>

      <nav class="nav" aria-label="主导航">
        <button v-for="group in navigation" :key="group.title" class="nav-item"
          :class="{ active: selectedGroup === group }" @click="switchTab(group.tabs[0][0])">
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
          <img
            v-if="!avatarFailed"
            src="https://github.com/TaiAiAc.png"
            alt="Quiteer Avatar"
            class="avatar"
            @error="avatarFailed = true"
          />
          <div v-else class="avatar avatar-fallback">Q</div>
          <div class="profile-info">
            <div class="profile-name">Quiteer</div>
            <div class="profile-sub">零污染 · 宿主严格只读</div>
          </div>
        </div>
      </div>
    </aside>

    <main class="main">
      <header v-if="popoutModuleId" class="topbar popout-topbar">
        <div class="detail-left">
          <span class="mini-dot" />
          <span class="card-title">Quiteer Loom · {{ currentDetailTitle }}（独立窗口）</span>
        </div>
      </header>

      <header v-else-if="showWorkspaceTopbar" class="topbar">
        <template v-if="workspaces.length > 0">
          <select
            :value="activeWorkspace?.id ?? ''"
            class="ver-select"
            style="min-width: 150px; max-width: 220px"
            title="切换当前工作区"
            @change="switchTopbarWorkspace(($event.target as HTMLSelectElement).value)"
          >
            <option value="" disabled>选择工作区...</option>
            <option v-for="ws in workspaces" :key="ws.id" :value="ws.id">
              {{ ws.name }} ({{ workspaceFolders(ws).length }} 目录)
            </option>
          </select>
          <select
            v-if="activeWorkspace"
            :value="projectRoot"
            class="ver-select"
            style="flex: 1; min-width: 200px"
            title="切换当前工作区内的源文件夹"
            @change="switchTopbarFolder(($event.target as HTMLSelectElement).value)"
          >
            <option v-for="folder in workspaceFolders(activeWorkspace)" :key="folder" :value="folder">
              {{ folderBasename(folder) }}{{ folder === activeWorkspace.path ? ' · 主要' : '' }} — {{ folder }}
            </option>
          </select>
          <button class="btn btn-soft" type="button" title="前往工作区配置管理多个文件夹" @click="switchTab('workspaces')">
            工作区配置
          </button>
        </template>
        <template v-else>
          <span class="card-meta" style="flex: 1">尚未配置工作区，请先新建工作区并添加本地源文件夹</span>
          <button class="btn btn-soft" type="button" @click="handlePickTopbarDir">
            + 新建工作区
          </button>
        </template>
        <button class="btn btn-primary" :disabled="loading || !projectRoot.trim()" @click="connectAndStart">
          {{ loading ? '启动中...' : health ? '刷新同步' : '一键启动并连接' }}
        </button>
        <button v-if="health" class="btn" title="停止当前项目后台守护进程" @click="stopCurrentDaemon">
          停止
        </button>
      </header>

      <!-- 统一详情页顶栏：二级分段导航 + 面包屑 + 弹出独立窗口 -->
      <div v-if="!popoutModuleId && (activeTab !== 'overview' || selectedGroup.tabs.length > 1)" class="detail-bar">
        <div class="detail-left">
          <button v-if="cameFromOverview && activeTab !== 'overview'" class="btn btn-sm" @click="switchTab('overview')">← 返回总览</button>
          <div v-if="selectedGroup.tabs.length > 1" class="seg-group" :aria-label="selectedGroup.title">
            <button
              v-for="[id, label] in selectedGroup.tabs"
              :key="id"
              class="seg-btn"
              :class="{ active: activeTab === id }"
              :aria-current="activeTab === id ? 'page' : undefined"
              type="button"
              @click="switchTab(id)"
            >
              {{ label }}
            </button>
          </div>
          <span v-else class="detail-title">{{ currentDetailTitle }}</span>
        </div>
        <button
          v-if="activeTab !== 'overview'"
          class="btn btn-soft btn-sm"
          title="弹出独立窗口展示本详情页，主窗口将自动回到总览首页"
          @click="handlePopoutCurrent"
        >
          ↗ 弹出独立窗口
        </button>
      </div>

      <!-- 主窗口总览首页（干净网格卡片入口） -->
      <section v-if="activeTab === 'overview'" class="content">
        <div v-if="selfCheck" class="card" style="padding: 10px 14px; margin-bottom: 12px">
          <div class="header-actions" style="justify-content: space-between; flex-wrap: wrap; gap: 8px">
            <div class="header-actions" style="flex-wrap: wrap; gap: 6px">
              <span class="pill" :class="selfCheck.ok ? 'pill-green' : 'pill-muted'">
                {{ selfCheck.ok ? '启动自检通过' : '启动自检有提醒' }} ({{ selfCheck.items.filter((i) => i.ok).length }}/{{ selfCheck.items.length }})
              </span>
              <span v-for="item in selfCheck.items" :key="item.id" class="pill" :class="item.ok ? 'pill-green' : 'pill-muted'" :title="item.detail">
                {{ item.ok ? '✓' : '!' }} {{ item.label }}
              </span>
            </div>
            <button class="btn btn-sm" type="button" @click="triggerSelfCheck(true)">重新自检</button>
          </div>
        </div>
        <div class="tip-banner tip-sage">
          <div class="tip-title">让你的 Agent 使用 Quiteer Loom</div>
          <div class="tip-body">
            在桌面端整理项目资料和待办。接入后，Agent 可以在自己的工作流里查询待办、获取代码诊断。
          </div>
          <button class="btn btn-primary btn-sm" type="button" @click="switchTab('setup', true)">一键接入 AI 工具</button>
        </div>

        <div v-if="telemetry" class="stats-grid">
          <div class="stat-card">
            <div class="stat-label">累计 Agent 调用</div>
            <div class="stat-value">{{ telemetry.totalCalls }} 次</div>
            <div class="stat-sub">Codex {{ telemetry.byCaller.codex ?? 0 }} · 反重力 {{ telemetry.byCaller.antigravity ?? 0 }}</div>
          </div>
          <div class="stat-card">
            <div class="stat-label">平均响应延迟</div>
            <div class="stat-value"><span class="mini-dot" />{{ telemetry.avgLatencyMs }} ms</div>
            <div class="stat-sub">Unix Socket / Named Pipe</div>
          </div>
          <div class="stat-card">
            <div class="stat-label">累计节省上下文</div>
            <div class="stat-value">~{{ telemetry.totalTokensSaved.toLocaleString() }} Tokens</div>
            <div class="stat-sub">极简诊断与任务包压缩</div>
          </div>
          <div class="stat-card">
            <div class="stat-label">当前项目诊断</div>
            <div class="stat-value">{{ health ? health.summary.errorCount + ' 个错误' : '等待诊断' }}</div>
            <div v-if="telemetry.loopAlerts.length" class="stat-sub">{{ telemetry.loopAlerts.length }} 项死循环预警</div>
            <button v-if="health" class="btn btn-sm" type="button" @click="switchTab('toolchain', true)">查看诊断</button>
          </div>
        </div>

        <div class="hub-grid">
          <button
            v-for="mod in DESKTOP_MODULES"
            :key="mod.id"
            class="hub-card"
            @click="switchTab(mod.id, true)"
          >
            <div class="hub-card-top">
              <span class="card-title">{{ mod.name }}</span>
              <span v-if="poppedModules.includes(mod.id)" class="pill pill-green">独立窗口中 ↗</span>
              <span v-else class="pill pill-muted">{{ mod.badge }}</span>
            </div>
            <div class="hub-card-desc">{{ mod.description }}</div>
            <div class="hub-card-foot">进入详情页 →</div>
          </button>

          <button class="hub-card" @click="switchTab('setup', true)">
            <div class="hub-card-top">
              <span class="card-title">一键接入 AI 工具</span>
              <span v-if="poppedModules.includes('setup')" class="pill pill-green">独立窗口中 ↗</span>
              <span v-else class="pill pill-green">4 端零配置</span>
            </div>
            <div class="hub-card-desc">自动探测 Claude Code / 反重力 / Codex / Cursor，带 .bak 备份一键写入与黄金套装勾选。</div>
            <div class="hub-card-foot">进入详情页 →</div>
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
            {{ telemetry?.acceptanceReady ? '托管状态 · 当前 0 错误，可随时验收' : '托管状态 · Codex / 反重力工具底座实时监控中' }}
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
              <span class="mini-dot" :class="{ muted: !telemetry.acceptanceReady }" />
              {{ telemetry.acceptanceReady ? '可验收 (0E)' : `${health?.summary.errorCount ?? 0} 个项目错误` }}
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
                    {{ ev.errorCount === 0 ? '0E 通过' : `${ev.errorCount}E ${ev.warningCount}W` }}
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
            <div>
              <div class="card-title">影子构建与开发服务</div>
              <div class="card-meta">在隔离影子目录中试跑项目 build / dev 并收集日志（零污染宿主仓库）；需先连接守护进程。</div>
            </div>
            <div class="header-actions">
              <button class="btn btn-sm" title="在影子隔离环境执行项目构建检查" :disabled="!health || engineBusy" @click="runEngine('run_shadow_build')">构建</button>
              <button class="btn btn-sm" title="在影子隔离环境启动项目 dev 服务" :disabled="!health || engineBusy" @click="runEngine('start_shadow_dev')">启动开发服务</button>
              <button class="btn btn-sm" title="查看影子构建与开发服务运行日志" :disabled="!health || engineBusy" @click="runEngine('get_runtime_logs')">查看日志</button>
              <button class="btn btn-sm" title="停止当前影子开发服务" :disabled="!health || engineBusy" @click="requestConfirm({ title: '停止开发服务？', message: '该项目的开发服务器及子进程将结束。', confirmLabel: '停止', onConfirm: () => runEngine('stop_shadow_dev') })">停止开发服务</button>
            </div>
          </div>
          <p v-if="engineBusy" role="status">正在执行…</p>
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
              <span class="pill" :class="health ? 'pill-green' : 'pill-muted'">{{ health ? '已就绪' : '未连接' }}</span>
              <button class="btn btn-primary btn-sm" type="button" :disabled="loading || !projectRoot.trim()" @click="connectAndStart">
                {{ loading ? '启动中...' : health ? '重新同步' : '启动守护进程' }}
              </button>
              <button v-if="health" class="btn btn-sm" type="button" @click="runLintNow">增量 Lint</button>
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
            <strong>{{ [preflight.hasVue && 'Vue', preflight.hasElectron && 'Electron', preflight.hasTauri && 'Tauri'].filter(Boolean).join(' + ') || 'TypeScript' }}</strong>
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
            <div class="stat-value">{{ health.summary.errorCount }} 错误 · {{ health.summary.warningCount }} 警告</div>
            <div class="stat-sub">涉及 {{ health.summary.totalFiles }} 个文件</div>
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
          <pre class="code-box">{{ diagResult?.compactText ?? '点击右上角「一键启动并连接」开始监听。' }}</pre>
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
              <button v-if="!feishuSession.loggedIn" class="btn btn-primary btn-sm" type="button" @click="feishuQrModalOpen = true">飞书扫码登录</button>
              <button v-else class="btn btn-sm" type="button" @click="handleLogoutFeishu">退出飞书登录</button>
            </div>
          </div>
        </div>

        <Teleport to="body">
          <div v-if="feishuQrModalOpen" class="todo-modal-mask" style="z-index: 960" @click.self="feishuQrModalOpen = false">
            <div class="confirm-dialog" style="text-align: center" role="dialog" aria-modal="true">
              <div class="confirm-title">使用飞书 App 扫码登录</div>
              <div class="confirm-body">扫码授权后自动通过本地回调保存登录态至 <code>~/.config/quiteer-loom/secrets/</code> 并自动续期，全程无需手填 App Secret。</div>
              <div style="width: 168px; height: 168px; margin: 0 auto 14px; border: 1px solid #e5e8e6; border-radius: 12px; display: grid; place-items: center; background: #fafbfa; font-size: 12px; color: #2f855a">
                飞书 OAuth 扫码区<br/>127.0.0.1:41928
              </div>
              <div class="confirm-actions" style="justify-content: center">
                <button class="btn btn-sm" type="button" @click="feishuQrModalOpen = false">取消</button>
                <button class="btn btn-primary btn-sm" type="button" :disabled="feishuLoggingIn" @click="handleStartFeishuQr">{{ feishuLoggingIn ? "等待浏览器扫码中..." : "打开飞书扫码页" }}</button>
              </div>
            </div>
          </div>
        </Teleport>

        <div class="split-workbench">
          <div class="card">
            <div class="card-header">
              <div class="card-title">工作区列表 ({{ workspaces.length }})</div>
              <button class="btn btn-primary btn-sm" type="button" @click="handlePickWorkspaceDir">+ 新建工作区</button>
            </div>
            <div v-if="workspaces.length === 0" class="empty-hint">
              尚未添加本地工作区，点击右上角「+ 新建工作区」接入你的第一个真实项目
            </div>
            <div
              v-for="ws in workspaces"
              :key="ws.id"
              class="task-row"
              :class="{ active: selectedWorkspace?.id === ws.id }"
              style="cursor: pointer"
              @click="selectedWorkspaceId = ws.id"
            >
              <div class="task-row-top">
                <strong>{{ ws.name }}</strong>
                <span class="pill" :class="isWorkspaceActive(ws) ? 'pill-green' : 'pill-muted'">
                  {{ isWorkspaceActive(ws) ? '当前激活' : `${workspaceFolders(ws).length} 文件夹 · ${ws.sources.length} 链接` }}
                </span>
              </div>
              <div class="task-row-meta mono" style="word-break: break-all">{{ ws.path }}</div>
              <div class="header-actions" style="margin-top: 6px">
                <button v-if="!isWorkspaceActive(ws)" class="btn btn-sm" type="button" @click.stop="activateWorkspace(ws)">设为当前</button>
                <button class="btn btn-sm" type="button" @click.stop="handleDeleteWorkspace(ws.id)">移除</button>
              </div>
            </div>
          </div>

          <div v-if="selectedWorkspace" style="display: flex; flex-direction: column; gap: 12px">
            <div class="card">
              <div class="card-header">
                <div>
                  <div class="card-title">项目设置 · {{ selectedWorkspace.name }}</div>
                  <div class="card-meta">支持同一工作区绑定多个本地代码文件夹，并指定其中一个为「主要」目录</div>
                </div>
              </div>

              <div class="header-actions" style="gap: 8px; margin-bottom: 14px">
                <span class="card-meta" style="flex-shrink: 0">项目名称</span>
                <input
                  v-model="workspaceNameDraft"
                  class="project-input"
                  placeholder="输入工作区项目名称（如：众讯OA）"
                  @keyup.enter="handleSaveWorkspaceName"
                  @blur="handleSaveWorkspaceName"
                />
                <button class="btn btn-soft btn-sm" type="button" @click="handleSaveWorkspaceName">保存名称</button>
              </div>

              <div class="card-header" style="margin-bottom: 8px">
                <div class="card-title" style="font-size: 13px">源文件夹 ({{ workspaceFolders(selectedWorkspace).length }})</div>
                <button class="btn btn-primary btn-sm" type="button" @click="handleAddWorkspaceFolder">+ 添加文件夹</button>
              </div>

              <div style="display: flex; flex-direction: column; gap: 6px">
                <div
                  v-for="folder in workspaceFolders(selectedWorkspace)"
                  :key="folder"
                  class="todo-row"
                  style="padding: 8px 12px"
                >
                  <div style="flex: 1; min-width: 0">
                    <div class="todo-title-line">
                      <strong>{{ folderBasename(folder) }}</strong>
                      <span v-if="folder === selectedWorkspace.path" class="pill pill-green">主要</span>
                      <span v-if="projectRoot.trim() === folder" class="pill pill-muted">当前连接</span>
                    </div>
                    <div class="card-meta mono" style="word-break: break-all">{{ folder }}</div>
                  </div>
                  <div class="header-actions" style="flex-shrink: 0">
                    <button
                      v-if="folder !== selectedWorkspace.path"
                      class="btn btn-sm"
                      type="button"
                      @click="handleSetPrimaryFolder(folder)"
                    >
                      设为主要
                    </button>
                    <button
                      v-if="workspaceFolders(selectedWorkspace).length > 1"
                      class="btn btn-sm"
                      type="button"
                      @click="handleRemoveWorkspaceFolder(folder)"
                    >
                      移除
                    </button>
                  </div>
                </div>
              </div>
            </div>

            <div class="card">
              <div class="card-header">
                <div>
                  <div class="card-title">{{ selectedWorkspace.name }} · 可用来源 ({{ selectedWorkspace.sources.length }})</div>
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

            <div v-if="sourceFormOpen" class="card" style="background: #fafbfa; margin-bottom: 12px">
              <div class="header-actions" style="flex-wrap: wrap; gap: 8px; margin-bottom: 8px">
                <select v-model="sourceDraft.kind" class="ver-select" @change="sourceDraft.pluginId = defaultPluginForKind(sourceDraft.kind)">
                  <option value="feishu-table">飞书表格 / Bug 表</option>
                  <option value="lanhu">蓝湖原型</option>
                  <option value="mastergo">MasterGo 设计稿</option>
                  <option value="custom">自定义</option>
                </select>
                <input v-model="sourceDraft.label" class="project-input" style="flex: 1; min-width: 140px" placeholder="链接名称（如：2.4.0 结算页原型）" />
                <input v-model="sourceDraft.releaseVersion" class="project-input" style="max-width: 130px" placeholder="版本号备注 (v2.4.0)" />
                <input v-model="sourceDraft.alias" class="project-input" style="max-width: 140px" placeholder="短别名 (lanhu-240)" />
              </div>
              <div class="header-actions" style="flex-wrap: wrap; gap: 8px">
                <input v-model="sourceDraft.url" class="project-input" style="flex: 1; min-width: 240px" placeholder="粘贴飞书表格 / 蓝湖项目 / MasterGo 页面完整链接..." />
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
              <button class="btn btn-primary" type="button" @click="openCreateTodoModal">+ 新增待办</button>
              <button v-if="hasTodoDraft" class="btn btn-soft btn-sm" type="button" @click="openCreateTodoModal">继续草稿</button>
              <button class="btn btn-sm" :class="{ 'btn-primary': todoFilter === 'all' }" @click="todoFilter = 'all'">全部 ({{ todos.length }})</button>
              <button class="btn btn-sm" :class="{ 'btn-primary': todoFilter === 'pending' }" @click="todoFilter = 'pending'">待处理 ({{ pendingTodoCount }})</button>
              <button class="btn btn-sm" :class="{ 'btn-primary': todoFilter === 'done' }" @click="todoFilter = 'done'">已完成</button>
            </div>
            <input v-model="todoSearch" class="project-input" style="max-width: 220px" placeholder="搜索待办..." />
          </div>

          <div v-if="filteredTodos.length === 0" class="empty-hint">当前筛选条件下暂无待办，点左上角「+ 新增待办」录入</div>
          <div v-for="t in filteredTodos" :key="t.id" class="todo-row">
            <button class="btn btn-sm" @click="handleToggleTodoStatus(t)">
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
                  <img v-if="att.previewUrl" :src="att.previewUrl" :alt="att.name" @click="lightboxSrc = att.previewUrl" />
                  <span v-else class="att-path-chip" :title="att.path">🖼 {{ att.name }}</span>
                </div>
              </div>
            </div>
            <div class="header-actions">
              <button class="btn btn-sm" @click="openEditTodoModal(t)">编辑</button>
              <button class="btn btn-sm" @click="handleDeleteTodo(t.id)">删除</button>
            </div>
          </div>
        </div>

        <TodoComposerModal
          :open="todoModalOpen"
          :editing-todo="editingTodo"
          :draft-key="todoDraftKey"
          @close="todoModalOpen = false"
          @submit="handleTodoModalSubmit"
          @draft-change="(v) => (hasTodoDraft = v)"
          @preview-image="(src) => (lightboxSrc = src)"
        />

        <div v-if="lightboxSrc" class="lightbox-mask" @click="lightboxSrc = null">
          <img :src="lightboxSrc" class="lightbox-img" alt="预览截图" />
        </div>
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
                <input v-model="taskSearch" class="project-input" style="max-width: 220px" placeholder="筛选任务条目..." />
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
              <div class="card-title">端口与进程雷达 ({{ filteredPorts.length }} / {{ ports.length }})</div>
              <div class="card-meta">自动识别进程名与用途，默认隐藏 Windows 系统端口，避免误杀关键系统服务。</div>
            </div>
            <button class="btn btn-primary btn-sm" type="button" @click="refreshPorts">重新扫描端口</button>
          </div>
          <div class="header-actions" style="justify-content: space-between; flex-wrap: wrap; gap: 8px; margin-bottom: 12px">
            <div class="seg-group">
              <button class="seg-btn" :class="{ active: portFilterMode === 'dev' }" type="button" @click="portFilterMode = 'dev'">
                仅开发进程
              </button>
              <button class="seg-btn" :class="{ active: portFilterMode === 'all' }" type="button" @click="portFilterMode = 'all'">
                全部 ({{ ports.length }})
              </button>
            </div>
            <input
              v-model="portSearch"
              class="project-input"
              style="max-width: 240px"
              placeholder="筛选端口号 / 进程名 / 用途..."
            />
          </div>
          <div v-if="filteredPorts.length === 0" class="empty-hint">
            {{ ports.length === 0 ? '暂无检测到监听端口，点击右上角「重新扫描端口」刷新' : '当前筛选下无匹配端口，可切换上方筛选条件或「全部」查看' }}
          </div>
          <table v-else class="clean-table">
            <thead>
              <tr>
                <th>端口</th>
                <th>进程名</th>
                <th>分类 / 说明</th>
                <th>PID</th>
                <th>监听地址</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="p in filteredPorts" :key="`${p.pid}-${p.port}`">
                <td class="mono"><strong>:{{ p.port }}</strong></td>
                <td class="mono">{{ p.command }}</td>
                <td>
                  <div class="header-actions" style="gap: 6px; flex-wrap: wrap">
                    <span class="pill" :class="p.meta.kind === 'dev' ? 'pill-green' : 'pill-muted'">{{ p.meta.label }}</span>
                    <span v-if="p.meta.hint" class="card-meta">{{ p.meta.hint }}</span>
                  </div>
                </td>
                <td class="mono muted-cell">{{ p.pid }}</td>
                <td class="mono muted-cell">{{ p.address }}</td>
                <td>
                  <span v-if="p.meta.kind === 'system'" class="pill pill-muted" title="系统核心进程受保护，不建议终止">系统保护</span>
                  <button
                    v-else
                    class="btn btn-sm"
                    type="button"
                    @click="requestConfirm({ title: `终止进程 ${p.command} (PID ${p.pid})？`, message: `将释放端口 :${p.port} 并结束对应进程。`, confirmLabel: '确认终止', danger: true, onConfirm: () => handleKillPid(p.pid) })"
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
            <div class="card-header" style="flex-wrap: nowrap; align-items: flex-start; gap: 8px">
              <div style="min-width: 0; flex: 1">
                <div class="card-title">{{ skill.name }}</div>
                <div class="card-meta mono" style="white-space: nowrap; overflow: hidden; text-overflow: ellipsis" :title="skill.source">{{ skill.source }}</div>
              </div>
              <div class="header-actions" style="flex-shrink: 0; gap: 6px">
                <span class="pill" :class="findInstalledSkill(skill.id, skill.skillFlag) ? 'pill-green' : 'pill-muted'">
                  {{ findInstalledSkill(skill.id, skill.skillFlag) ? '已安装' : skill.trustBadge }}
                </span>
                <button
                  v-if="findInstalledSkill(skill.id, skill.skillFlag)"
                  class="btn btn-sm"
                  style="padding: 4px 6px; display: inline-flex; align-items: center; justify-content: center"
                  type="button"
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
                </button>
                <button
                  v-else
                  class="btn btn-sm"
                  style="padding: 4px 6px; display: inline-flex; align-items: center; justify-content: center"
                  type="button"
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
                </button>
              </div>
            </div>
            <p class="desc" style="margin: 6px 0 10px">{{ skill.description }}</p>
            <div class="card-meta">{{ skill.author }} · 占用 {{ skill.tokenFootprint }}</div>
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
            <input v-model="snapshotLabel" class="project-input" style="max-width: 280px" placeholder="快照标签（如 before-refactor）" />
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

    <transition name="toast-fade">
      <div v-if="toastMessage" class="toast">{{ toastMessage }}</div>
    </transition>
  
    <Teleport to="body">
      <div v-if="confirmDialog.open" class="todo-modal-mask" style="z-index: 980" @click.self="confirmDialog.open = false">
        <div class="confirm-dialog" role="alertdialog" aria-modal="true">
          <div class="confirm-title">{{ confirmDialog.title }}</div>
          <div class="confirm-body">{{ confirmDialog.message }}</div>
          <div class="confirm-actions">
            <button class="btn btn-sm" type="button" @click="confirmDialog.open = false">取消</button>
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
      </div>
    </Teleport>
</div>
</template>

<style scoped>
.shadow-subnav { justify-content: flex-start; overflow-x: auto; }
.engine-output { max-height: 20rem; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; }
</style>

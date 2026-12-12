import { watch } from 'vue';
import type {
  ActivityEvent,
  FeishuTaskComment,
  FeishuTaskDetail,
  FeishuTaskResult,
  FeishuTaskStatus,
  FeishuTaskSummary,
  DaemonHealthResult,
  TriggerLintResult,
  GetDiagnosticsResult,
  AgentTaskPacket,
  QuiteerPluginManifest,
  TaskPacketListItem,
  TelemetrySnapshot,
} from '@shadow/protocol';
import { Channel, convertFileSrc, invoke as tauriInvoke } from '@tauri-apps/api/core';
import type { AgentAdapterId } from '../modules/agent-adapters';

interface TauriInternals {
  invoke: <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
}

export interface PreflightReport {
  exists: boolean;
  hasVue: boolean;
  hasElectron: boolean;
  hasTauri: boolean;
  hasTsconfig: boolean;
  eslintMode: string;
  hasLocalOxlint: boolean;
  hasTs7Mapper: boolean;
  hasVueTsc: boolean;
  recommendedTypecheck: string;
}

export interface ListeningPortEntry {
  command: string;
  pid: number;
  port: number;
  address: string;
}

export interface ProjectRulesState {
  content: string;
  files: Array<{ path: string; exists: boolean; bytes: number }>;
}

export interface GitWorktreeEntry {
  path: string;
  branch: string;
}

export interface SafetySnapshotEntry {
  untrackedOmitted?: boolean;
  refName: string;
  label: string;
  sha: string;
}

function getTauriInvoke(): TauriInternals['invoke'] | null {
  const w = window as unknown as { __TAURI_INTERNALS__?: TauriInternals };
  return w.__TAURI_INTERNALS__?.invoke ?? null;
}

export function isTauriRuntime(): boolean {
  return getTauriInvoke() !== null;
}

export async function notifyDesktop(title: string, body: string): Promise<void> {
  const invoke = getTauriInvoke();
  if (!invoke) return;
  try {
    await invoke<void>('send_desktop_notification', { title, body });
  } catch {
    // ignore
  }
}

export async function updateTrayStatus(statusText: string): Promise<void> {
  const invoke = getTauriInvoke();
  if (!invoke) return;
  try {
    await invoke<void>('update_tray_status', { statusText });
  } catch {
    // ignore
  }
}

export async function listenTrayEvents(handlers: {
  onConfirmHide?: () => void;
  onQuickScan: () => void;
  onQuickSnapshot: () => void;
  onNavigate: (tab: string | null, project: string | null) => void;
}): Promise<() => void> {
  const invoke = getTauriInvoke();
  if (!invoke) return () => {};
  try {
    const { listen } = await import('@tauri-apps/api/event');
    const un1 = await listen('tray://quick-scan', () => handlers.onQuickScan());
    const un2 = await listen('tray://quick-snapshot', () => handlers.onQuickSnapshot());
    const navigate = async () => {
      const target = await invoke<[string | null, string | null] | null>('take_main_navigation');
      if (Array.isArray(target) && target.length === 2) handlers.onNavigate(...target);
    };
    const un3 = await listen('tray://navigate', navigate);
    await navigate();
    const un4 = handlers.onConfirmHide
      ? await listen('tray://confirm-hide', handlers.onConfirmHide, { target: 'main' }) : undefined;
    return () => {
      un4?.();
      un1();
      un2();
      un3();
    };
  } catch {
    return () => {};
  }
}

export async function hideMainToTray(): Promise<void> {
  await getTauriInvoke()?.('hide_main_to_tray');
}

export async function startManagedDaemon(projectRoot: string): Promise<void> {
  const invoke = getTauriInvoke();
  if (!invoke) return;
  await invoke<string>('start_daemon', { projectRoot });
}

export async function stopManagedDaemon(projectRoot: string): Promise<void> {
  const invoke = getTauriInvoke();
  if (!invoke) return;
  await invoke<string>('stop_daemon', { projectRoot });
}

export async function queryTelemetry(projectRoot: string): Promise<TelemetrySnapshot> {
  const invoke = getTauriInvoke();
  if (!invoke) {
    const now = Date.now();
    return {
      totalCalls: 14,
      totalTokensSaved: 18420,
      avgLatencyMs: 3,
      byCaller: { codex: 8, antigravity: 6 },
      convergenceHistory: [
        { timestamp: new Date(now - 300_000).toISOString(), errorCount: 6, warningCount: 3 },
        { timestamp: new Date(now - 240_000).toISOString(), errorCount: 4, warningCount: 2 },
        { timestamp: new Date(now - 180_000).toISOString(), errorCount: 2, warningCount: 2 },
        { timestamp: new Date(now - 120_000).toISOString(), errorCount: 1, warningCount: 1 },
        { timestamp: new Date(now - 60_000).toISOString(), errorCount: 0, warningCount: 1 },
      ],
      loopAlerts: [],
      acceptanceReady: true,
      recentEvents: [
        {
          id: 'ev-104',
          timestamp: new Date(now - 18_000).toISOString(),
          caller: 'codex',
          tool: 'get_diagnostics',
          files: ['src/App.vue'],
          durationMs: 2,
          errorCount: 0,
          warningCount: 1,
          estimatedTokensSaved: 420,
          status: 'ok',
        },
        {
          id: 'ev-103',
          timestamp: new Date(now - 65_000).toISOString(),
          caller: 'antigravity',
          tool: 'get_project_context',
          files: [],
          durationMs: 4,
          errorCount: 1,
          warningCount: 1,
          estimatedTokensSaved: 1280,
          status: 'errors',
          note: 'Vue 3.5 + Electron',
        },
        {
          id: 'ev-102',
          timestamp: new Date(now - 130_000).toISOString(),
          caller: 'codex',
          tool: 'trigger_lint',
          files: ['src/stores/user.ts'],
          durationMs: 38,
          errorCount: 2,
          warningCount: 2,
          estimatedTokensSaved: 690,
          status: 'errors',
        },
      ],
    };
  }
  const raw = await invoke<string>('query_telemetry', { projectRoot });
  const parsed = JSON.parse(raw) as { ok: boolean; result?: TelemetrySnapshot; error?: { message: string } };
  if (!parsed.ok || !parsed.result) {
    throw new Error(parsed.error?.message ?? 'Telemetry query failed');
  }
  return parsed.result;
}

export async function queryDaemonHealth(projectRoot: string): Promise<DaemonHealthResult> {
  const invoke = getTauriInvoke();
  if (!invoke) {
    return {
      pid: 42108,
      projectRoot,
      projectHash: 'a1b2c3d4e5f60718',
      shadowDir: '~/.cache/shadow-toolchain/a1b2c3d4e5f60718',
      socketPath: '~/.cache/shadow-toolchain/a1b2c3d4e5f60718/daemon.sock',
      uptimeMs: 124_000,
      engines: {
        lint: { name: 'oxlint', active: true, status: 'ready', detail: 'incremental <100ms' },
        typecheck: { name: 'ts7', active: true, status: 'ready', hasVerifiedResult: true, detail: '@vue/content-mapper' },
      },
      summary: {
        totalFiles: 1,
        errorCount: 0,
        warningCount: 1,
        infoCount: 0,
        bySource: { oxlint: 1, ts7: 0, 'vue-tsc': 0 },
      },
    };
  }
  const raw = await invoke<string>('query_daemon_health', { projectRoot });
  const parsed = JSON.parse(raw) as { ok: boolean; result?: DaemonHealthResult; error?: { message: string } };
  if (!parsed.ok || !parsed.result) {
    throw new Error(parsed.error?.message ?? 'Daemon health query failed');
  }
  return parsed.result;
}

export async function queryDiagnostics(
  projectRoot: string,
  files?: string[],
): Promise<GetDiagnosticsResult> {
  const invoke = getTauriInvoke();
  if (!invoke) {
    return {
      summary: {
        totalFiles: 1,
        errorCount: 0,
        warningCount: 1,
        infoCount: 0,
        bySource: { oxlint: 1, ts7: 0, 'vue-tsc': 0 },
      },
      diagnostics: [
        {
          file: 'src/App.vue',
          line: 18,
          column: 10,
          code: 'eslint/no-unused-vars',
          message: "'count' is declared but never used.",
          severity: 'warning',
          source: 'oxlint',
        },
      ],
      compactText: [
        '# src/App.vue (1W)',
        "18:10 [eslint/no-unused-vars] (warn) 'count' is declared but never used.",
      ].join('\n'),
      engineStatus: {
        lint: { name: 'oxlint', active: true, status: 'ready' },
        typecheck: { name: 'ts7', active: true, status: 'ready', hasVerifiedResult: true },
      },
    };
  }
  const raw = await invoke<string>('query_diagnostics', { projectRoot, files: files ?? [] });
  const parsed = JSON.parse(raw) as { ok: boolean; result?: GetDiagnosticsResult; error?: { message: string } };
  if (!parsed.ok || !parsed.result) {
    throw new Error(parsed.error?.message ?? 'Diagnostics query failed');
  }
  return parsed.result;
}

export async function triggerIncrementalLint(projectRoot: string): Promise<void> {
  const invoke = getTauriInvoke();
  if (!invoke) return;
  const raw = await invoke<string>('trigger_lint', { projectRoot, files: [] });
  const reply = JSON.parse(raw) as { ok: boolean; result?: TriggerLintResult; error?: { message: string } };
  if (!reply.ok || !reply.result) throw new Error(reply.error?.message ?? '未收到 Lint 结果');
  if (reply.result.lintFailure) throw new Error(reply.result.lintFailure);
  if (!reply.result.scannedFiles?.length) throw new Error('Lint 没有执行扫描');
}

export async function detectInstalledAgents(): Promise<Record<AgentAdapterId, boolean>> {
  const invoke = getTauriInvoke();
  if (!invoke) {
    return { 'claude-code': false, antigravity: true, codex: true, cursor: false, deepseek: false };
  }
  const raw = await invoke<string>('detect_installed_agents');
  return JSON.parse(raw) as Record<AgentAdapterId, boolean>;
}

export async function configureDeepSeek(projectRoot: string, disabled: string, externalMcp: string): Promise<string> {
  const invoke = getTauriInvoke();
  if (!invoke) throw new Error('请在桌面应用中生成 DSH 配置。');
  const raw = await invoke<string>('configure_deepseek', { projectRoot, disabled, externalMcp });
  const receipt = JSON.parse(raw);
  if (!receipt.ok || typeof receipt.launchCommand !== 'string') throw new Error('未收到 DSH 启动命令。');
  return receipt.launchCommand;
}

export async function writeAgentConfig(
  targetPath: string,
  content: string,
  projectRoot: string,
): Promise<{ writtenPath: string; backupPath: string | null }> {
  const invoke = getTauriInvoke();
  if (!invoke) {
    return { writtenPath: targetPath, backupPath: `${targetPath}.bak.preview` };
  }
  const raw = await invoke<string>('write_agent_config', { targetPath, content, projectRoot });
  return JSON.parse(raw) as { writtenPath: string; backupPath: string | null };
}

export interface HarnessReport { enabled: boolean; project: string; agents: string[]; errors: string[] }
export async function configureHarness(action: 'sync' | 'on' | 'off', project: string, disabled: string): Promise<HarnessReport> {
  const invoke = getTauriInvoke();
  if (!invoke) throw new Error('请在桌面应用中管理自动接入。');
  return JSON.parse(await invoke<string>('configure_harness', { action, project, disabled }));
}

export async function runProjectPreflight(projectRoot: string): Promise<PreflightReport> {
  const invoke = getTauriInvoke();
  if (!invoke) {
    return {
      exists: true,
      hasVue: true,
      hasElectron: true,
      hasTauri: false,
      hasTsconfig: true,
      eslintMode: 'eslint-v9-flat',
      hasLocalOxlint: true,
      hasTs7Mapper: true,
      hasVueTsc: true,
      recommendedTypecheck: 'ts7 + @vue/content-mapper',
    };
  }
  const raw = await invoke<string>('run_project_preflight', { projectRoot });
  return JSON.parse(raw) as PreflightReport;
}

export async function scanListeningPorts(projectRoot?: string): Promise<ListeningPortEntry[]> {
  const invoke = getTauriInvoke();
  if (!invoke) return [];
  const raw = await invoke<string>('scan_listening_ports', { projectRoot });
  return JSON.parse(raw) as ListeningPortEntry[];
}

export async function killProcessByPid(pid: number, projectRoot?: string): Promise<void> {
  const invoke = getTauriInvoke();
  if (!invoke) return;
  await invoke<string>('kill_process', { pid, projectRoot });
}

export async function readProjectRules(projectRoot: string): Promise<ProjectRulesState> {
  const invoke = getTauriInvoke();
  if (!invoke) {
    return {
      content: '# Project AI Rules\n\n- 严格保持宿主项目配置只读\n- 修改 .vue / .ts 后通过 shadow-check 检查诊断\n',
      files: [
        { path: '~/.codex/AGENTS.md', exists: true, bytes: 420 },
        { path: '~/.gemini/config/rules/quiteer-loom.md', exists: true, bytes: 420 },
        { path: '~/.claude/CLAUDE.md', exists: false, bytes: 0 },
      ],
    };
  }
  const raw = await invoke<string>('read_project_rules', { projectRoot });
  return JSON.parse(raw) as ProjectRulesState;
}

export async function syncProjectRules(
  projectRoot: string,
  content: string,
  targets: string[],
): Promise<string[]> {
  const invoke = getTauriInvoke();
  if (!invoke) return targets;
  const raw = await invoke<string>('sync_project_rules', { projectRoot, content, targets });
  const parsed = JSON.parse(raw) as { synced: string[] };
  return parsed.synced;
}

export async function listGitWorktrees(projectRoot: string): Promise<GitWorktreeEntry[]> {
  const invoke = getTauriInvoke();
  if (!invoke) return [];
  const raw = await invoke<string>('list_git_worktrees', { projectRoot });
  return JSON.parse(raw) as GitWorktreeEntry[];
}

export async function createSafetySnapshot(
  projectRoot: string,
  label: string,
): Promise<SafetySnapshotEntry> {
  const invoke = getTauriInvoke();
  if (!invoke) {
    return { refName: `refs/quiteer-snapshots/${Date.now()}-${label}`, label, sha: '9f4a2c1' };
  }
  const raw = await invoke<string>('create_safety_snapshot', { projectRoot, label });
  const parsed = JSON.parse(raw) as SafetySnapshotEntry;
  return { ...parsed, label, sha: parsed.sha.slice(0, 7) };
}

export async function listSafetySnapshots(projectRoot: string): Promise<SafetySnapshotEntry[]> {
  const invoke = getTauriInvoke();
  if (!invoke) {
    return [{ refName: 'refs/quiteer-snapshots/pre-ai-refactor', label: 'pre-ai-refactor', sha: '9f4a2c1' }];
  }
  const raw = await invoke<string>('list_safety_snapshots', { projectRoot });
  return JSON.parse(raw) as SafetySnapshotEntry[];
}


export async function installCuratedSkill(
  projectRoot: string,
  source: string,
  skillFlag: string | undefined,
  globalScope: boolean,
): Promise<void> {
  const invoke = getTauriInvoke();
  if (!invoke) return;
  await invoke<string>('install_curated_skill', {
    projectRoot,
    source,
    skillFlag: skillFlag ?? null,
    globalScope,
  });
}

export async function uninstallSkill(projectRoot: string, skillName: string): Promise<void> {
  const invoke = getTauriInvoke();
  if (!invoke) return;
  await invoke<string>('uninstall_skill', {
    projectRoot,
    skillName,
  });
}

export interface InstalledSkillInfo {
  name: string;
  alwaysOnTokens: number;
  triggerTokens: number;
}

export async function listInstalledSkills(projectRoot: string): Promise<InstalledSkillInfo[]> {
  const invoke = getTauriInvoke();
  if (!invoke) {
    return [
      { name: 'quiteer-shadow', alwaysOnTokens: 48, triggerTokens: 310 },
      { name: 'modern-web-guidance', alwaysOnTokens: 54, triggerTokens: 640 },
    ];
  }
  const raw = await invoke<string>('list_installed_skills', { projectRoot });
  return JSON.parse(raw) as InstalledSkillInfo[];
}


export async function discoverExternalPlugins(): Promise<QuiteerPluginManifest[]> {
  const invoke = getTauriInvoke();
  if (!invoke) {
    return [
      {
        id: 'quiteer-plugin-feishu-bugs',
        name: '飞书 Bug 表（示例外部插件）',
        version: '0.1.0',
        kind: 'bug-tracker',
        description: '拉取指派给你的待修 Bug 并自动把鉴权截图落盘到本地影子目录',
        entry: './index.mjs',
        capabilities: { pull: true, materialize: true, reportBack: true },
      },
      {
        id: 'quiteer-plugin-mastergo',
        name: 'MasterGo DSL（示例外部插件）',
        version: '0.1.0',
        kind: 'design',
        description: '清洗设计稿图层噪声为 design.compact.json，供 UI 还原直接读取',
        entry: './index.mjs',
        capabilities: { pull: true, materialize: true },
      },
    ];
  }
  const raw = await invoke<string>('discover_external_plugins');
  return JSON.parse(raw) as QuiteerPluginManifest[];
}

export async function queryTasks(projectRoot: string): Promise<TaskPacketListItem[]> {
  const invoke = getTauriInvoke();
  if (!invoke) {
    return [
      {
        taskId: 'BUG-1042',
        sourcePlugin: 'quiteer-plugin-feishu-bugs',
        title: '设置页切换深浅模式后侧边栏边框闪烁',
        kind: 'bug',
        assetCount: 2,
        hasDesignDsl: false,
        estimatedTokens: 185,
        createdAt: new Date().toISOString(),
      },
      {
        taskId: 'UI-208',
        sourcePlugin: 'quiteer-plugin-mastergo',
        title: '工作台顶部搜索栏与筛选胶囊还原',
        kind: 'ui',
        assetCount: 1,
        hasDesignDsl: true,
        estimatedTokens: 240,
        createdAt: new Date(Date.now() - 3600_000).toISOString(),
      },
    ];
  }
  const raw = await invoke<string>('query_tasks', { projectRoot });
  const parsed = JSON.parse(raw) as { ok: boolean; result?: TaskPacketListItem[] };
  return parsed.ok && parsed.result ? parsed.result : [];
}

export async function queryTaskPacket(
  projectRoot: string,
  taskId: string,
): Promise<AgentTaskPacket | null> {
  const invoke = getTauriInvoke();
  if (!invoke) {
    return {
      taskId,
      sourcePlugin: taskId.startsWith('UI') ? 'quiteer-plugin-mastergo' : 'quiteer-plugin-feishu-bugs',
      title: taskId.startsWith('UI')
        ? '工作台顶部搜索栏与筛选胶囊还原'
        : '设置页切换深浅模式后侧边栏边框闪烁',
      kind: taskId.startsWith('UI') ? 'ui' : 'bug',
      summaryMdPath: `~/.cache/shadow-toolchain/a1b2c3d4e5f60718/tasks/${taskId}/task.md`,
      designDslPath: taskId.startsWith('UI')
        ? `~/.cache/shadow-toolchain/a1b2c3d4e5f60718/tasks/${taskId}/design.compact.json`
        : undefined,
      assets: [
        `~/.cache/shadow-toolchain/a1b2c3d4e5f60718/tasks/${taskId}/assets/shot-1.png`,
      ],
      createdAt: new Date().toISOString(),
      estimatedTokens: 185,
      compactText: [
        `# ${taskId}: ${taskId.startsWith('UI') ? '工作台顶部搜索栏还原' : '侧边栏边框闪烁修复'}`,
        '- 现象：切换状态时出现 1px 抖动，详见本地截图 shot-1.png',
        '- 验收：0 Lint/TS 错误 + DevTools 截图对齐，不改宿主配置',
        '',
        'Local Assets (no auth required):',
        `- ~/.cache/shadow-toolchain/a1b2c3d4e5f60718/tasks/${taskId}/assets/shot-1.png`,
      ].join('\n'),
    };
  }
  const raw = await invoke<string>('query_task_packet', { projectRoot, taskId });
  const parsed = JSON.parse(raw) as { ok: boolean; result?: AgentTaskPacket };
  return parsed.ok && parsed.result ? parsed.result : null;
}


export interface TaskVersionMeta {
  version: number;
  releaseVersion?: string;
  createdAt: string;
  pinned: boolean;
  sizeBytes: number;
  assetCount: number;
  hasDesignDsl: boolean;
}

export interface VersionedTaskDetail extends AgentTaskPacket {
  tableSummary?: string;
  releaseVersion?: string;
  version: number;
  currentVersion: number;
  maxVersions: number;
  totalSizeBytes: number;
  versions: TaskVersionMeta[];
}

export async function queryTaskPacketVersion(
  projectRoot: string,
  taskId: string,
  version?: number,
): Promise<VersionedTaskDetail | null> {
  const invoke = getTauriInvoke();
  if (!invoke) {
    const base = await queryTaskPacket(projectRoot, taskId);
    if (!base) return null;
    const ver = version ?? 3;
    return {
      ...base,
      releaseVersion: 'v2.4.0',
      version: ver,
      currentVersion: 3,
      maxVersions: 5,
      totalSizeBytes: 1_840_000,
      compactText: `[业务迭代 v2.4.0 · 拉取批次 r${ver} / 共 3 次]\n${base.compactText}`,
      versions: [
        { version: 3, createdAt: new Date().toISOString(), pinned: false, sizeBytes: 640_000, assetCount: 2, hasDesignDsl: taskId.startsWith('UI') },
        { version: 2, createdAt: new Date(Date.now() - 7200_000).toISOString(), pinned: true, sizeBytes: 620_000, assetCount: 2, hasDesignDsl: taskId.startsWith('UI') },
        { version: 1, createdAt: new Date(Date.now() - 86400_000).toISOString(), pinned: false, sizeBytes: 580_000, assetCount: 1, hasDesignDsl: false },
      ],
    };
  }
  const raw = await invoke<string>('query_task_packet', { projectRoot, taskId, version: version ?? null });
  const parsed = JSON.parse(raw) as { ok: boolean; result?: VersionedTaskDetail };
  return parsed.ok && parsed.result ? parsed.result : null;
}

export async function manageTaskVersion(
  projectRoot: string,
  taskId: string,
  action: 'pin' | 'unpin' | 'delete' | 'prune',
  version?: number,
  maxVersions?: number,
): Promise<{ removedVersions: number[]; freedBytes: number; remainingCount: number }> {
  const invoke = getTauriInvoke();
  if (!invoke) {
    return { removedVersions: action === 'prune' ? [1] : [], freedBytes: 580_000, remainingCount: 2 };
  }
  const raw = await invoke<string>('manage_task_version', {
    projectRoot,
    taskId,
    action,
    version: version ?? null,
    maxVersions: maxVersions ?? null,
  });
  const parsed = JSON.parse(raw) as { ok: boolean; error?: { message: string }; result?: { removedVersions: number[]; freedBytes: number; remainingCount: number } };
  if (!parsed.ok || !parsed.result) throw new Error(parsed.error?.message ?? '版本操作失败，请刷新后重试。');
  return parsed.result;
}


export interface TodoAttachmentItem {
  id: string;
  name: string;
  mimeType: string;
  sha256: string;
  path: string;
  sizeBytes: number;
  createdAt: string;
  previewPath?: string;
  previewUrl?: string;
}

export interface TodoAttachmentUpload {
  name?: string;
  mimeType: string;
  dataBase64: string;
}

export function todoAttachmentPreview(attachment: TodoAttachmentItem): string | undefined {
  return attachment.previewUrl;
}

export interface WorkspaceTodoItem {
  id: string;
  revision?: number;
  title: string;
  note?: string;
  contentHtml?: string;
  attachments?: TodoAttachmentItem[];
  priority: 'high' | 'normal';
  status: 'pending' | 'in-progress' | 'done';
  createdAt: string;
  completedAt?: string;
}

export async function queryWorkspaceTodos(projectRoot: string): Promise<WorkspaceTodoItem[]> {
  const invoke = getTauriInvoke();
  if (!invoke) return [];
  const reply = JSON.parse(await invoke<string>('query_todos', { projectRoot }));
  if (!reply.ok || !Array.isArray(reply.result?.todos)) {
    throw new Error(reply.error?.message || '无法读取待办列表');
  }
  return reply.result.todos.map((todo: WorkspaceTodoItem) => ({
    ...todo,
    attachments: todo.attachments?.map(att => ({
      ...att, previewUrl: att.previewPath ? convertFileSrc(att.previewPath) : undefined,
    })),
  }));
}

async function writeTodo(command: string, args: Record<string, unknown>) {
  const invoke = getTauriInvoke();
  if (!invoke) throw new Error('请在桌面端连接守护进程。');
  let raw: string;
  try {
    raw = await invoke<string>(command, args);
  } catch (err) {
    if (command === 'create_todo') {
      throw new Error(`未收到创建确认，请检查连接后在原表单重试。 ${String(err)}`);
    }
    throw new Error(`请检查守护进程连接后重试。 ${String(err)}`);
  }
  const reply = JSON.parse(raw);
  if (command === 'create_todo' && reply?.error?.code === 'METHOD_NOT_FOUND') {
    throw new Error('请用当前版本重启项目守护进程，再从此表单提交。');
  }
  if (reply?.ok !== true) throw new Error(reply?.error?.message || '守护进程未确认写入。');
  return reply.result;
}

function savedTodo(item: WorkspaceTodoItem | null, expectedId?: string): WorkspaceTodoItem {
  if (!item || typeof item.id !== 'string' || !item.id || (expectedId && item.id !== expectedId)) {
    throw new Error('未收到有效的待办记录。');
  }
  return item;
}

export async function createWorkspaceTodo(
  projectRoot: string,
  payload: {
    creationKey: string;
    title: string;
    note?: string;
    contentHtml?: string;
    attachments?: TodoAttachmentUpload[];
    priority?: 'high' | 'normal';
  },
): Promise<WorkspaceTodoItem> {
  const item = await writeTodo('create_todo', {
    projectRoot,
    creationKey: payload.creationKey,
    title: payload.title,
    note: payload.note ?? null,
    contentHtml: payload.contentHtml ?? null,
    attachmentsJson: payload.attachments?.length ? JSON.stringify(payload.attachments) : null,
    priority: payload.priority ?? 'normal',
  });
  return savedTodo(item);
}

export async function editWorkspaceTodoItem(
  projectRoot: string,
  payload: {
    id: string;
    title?: string;
    note?: string;
    contentHtml?: string;
    attachments?: TodoAttachmentUpload[];
    keepAttachmentIds?: string[];
    expectedRevision: number | undefined;
    priority?: 'high' | 'normal';
    status?: 'pending' | 'in-progress' | 'done';
  },
): Promise<WorkspaceTodoItem> {
  if (payload.expectedRevision === undefined) {
    throw new Error('请重启当前项目的守护进程，刷新待办并重新打开最新记录。');
  }
  const item = await writeTodo('edit_todo', {
    projectRoot,
    id: payload.id,
    expectedRevision: payload.expectedRevision,
    title: payload.title ?? null,
    note: payload.note ?? null,
    contentHtml: payload.contentHtml ?? null,
    attachmentsJson: payload.attachments?.length ? JSON.stringify(payload.attachments) : null,
    keepAttachmentIdsJson: payload.keepAttachmentIds ? JSON.stringify(payload.keepAttachmentIds) : null,
    priority: payload.priority ?? null,
    status: payload.status ?? null,
  });
  return savedTodo(item, payload.id);
}

export async function removeWorkspaceTodoItem(projectRoot: string, id: string): Promise<void> {
  const result = await writeTodo('remove_todo', { projectRoot, id });
  if (!Array.isArray(result)) throw new Error('未收到删除确认。');
}


export interface RuntimePrereqs {
  externalMcp?: Record<string, { command: string; args: string[] }>;
  node: boolean;
  npx: boolean;
  uvx: boolean;
  bundledSidecar: boolean;
  mcpCommand?: string | null;
  mcpServerPath?: string | null;
}

export async function detectRuntimePrereqs(): Promise<RuntimePrereqs> {
  if (isTauriRuntime()) {
    try {
      return JSON.parse(await tauriInvoke<string>('detect_runtime_prereqs')) as RuntimePrereqs;
    } catch {
      // fallback
    }
  }
  return { node: true, npx: true, uvx: false, bundledSidecar: true };
}


export interface StartupSelfCheckItem {
  id: string;
  label: string;
  ok: boolean;
  detail: string;
}

export interface StartupSelfCheckResult {
  ok: boolean;
  checkedAt: string;
  items: StartupSelfCheckItem[];
}

export async function runStartupSelfCheck(): Promise<StartupSelfCheckResult> {
  const { ok, items } = JSON.parse(await tauriInvoke<string>('run_startup_self_check'));
  if (typeof ok !== 'boolean' || !Array.isArray(items) || !items.length ||
      !items.every(item => item && typeof item.ok === 'boolean' && typeof item.label === 'string')) {
    throw new Error('自检返回了无效结果');
  }
  return { ok, items, checkedAt: new Date().toLocaleTimeString() };
}


export type WorkspaceSourceKind = 'feishu-table' | 'lanhu' | 'mastergo' | 'custom' | 'api-doc' | 'scenario';

export interface WorkspaceSourceItem {
  alias: string;
  label: string;
  kind: WorkspaceSourceKind;
  purpose?: string;
  pluginId: string;
  url: string;
  releaseVersion: string;
}

export async function pullWorkspaceSource(projectRoot: string, alias: string): Promise<void> {
  const raw = await tauriInvoke<string>('pull_workspace_source', { projectRoot, alias });
  const response = JSON.parse(raw);
  if (response.error || !response.result?.packet) {
    throw new Error(response.error?.message ?? '拉取完成后未找到任务包');
  }
}

export interface LanhuFailedPage {
  title: string;
  url: string;
  reason?: string;
}

export interface LanhuCatalogPage {
  title: string;
  url: string;
  playerUrl?: string;
  syncedAt?: number;
  charCount?: number;
  blank?: true;
}

export interface LanhuCatalogState {
  url: string;
  updatedAt: number;
  pages: LanhuCatalogPage[];
  selectedUrls: string[];
  failedPages?: LanhuFailedPage[];
}

export interface LanhuCachedPage {
  title: string;
  url: string;
  body: string;
  blank?: true;
  at: number;
  screenshotPath?: string;
}

export interface LanhuQueueState {
  running: boolean;
  cancelled: boolean;
  total: number;
  completed: number;
  skipped: number;
  currentTitle?: string;
  lastError?: string;
  startedAt?: number;
  failedPages?: LanhuFailedPage[];
}

export async function manageLanhuCatalog(
  projectRoot: string,
  alias: string,
  action: 'get' | 'sync' | 'select' | 'pull' | 'refresh' | 'enqueue' | 'enqueue-refresh' | 'retry-failed' | 'cancel' | 'page',
  opts?: { selectedUrls?: string[]; pageUrl?: string },
): Promise<{
  catalog?: LanhuCatalogState | null;
  queue?: LanhuQueueState | null;
  page?: LanhuCachedPage | null;
  pulledCount?: number;
  nextPullAt?: number;
  serviceNextPullAt?: number;
  compactText: string;
}> {
  const raw = await tauriInvoke<string>('manage_lanhu_catalog', {
    projectRoot,
    alias,
    action,
    selectedUrls: opts?.selectedUrls ?? null,
    pageUrl: opts?.pageUrl ?? null,
  });
  const response = JSON.parse(raw);
  if (response.error || !response.result) {
    throw new Error(response.error?.message ?? '蓝湖目录操作失败');
  }
  return response.result;
}

export async function inspectWorkspaceDocument(projectRoot: string, alias: string, action: 'read' | 'refresh' | 'start' | 'finish' | 'status' | 'forget'): Promise<{compactText: string; nextPullAt?: number}> {
  const response = JSON.parse(action === 'read' || action === 'refresh'
    ? await tauriInvoke<string>('pull_workspace_source', { projectRoot, alias, refresh: action === 'refresh' })
    : await tauriInvoke<string>('workspace_document_login', { projectRoot, alias, action }));
  if (response.error || typeof response.result?.compactText !== 'string') {
    throw new Error(response.error?.message ?? '未收到文档读取结果');
  }
  return response.result;
}

export async function queryWorkspaceSources(projectRoot: string): Promise<WorkspaceSourceItem[]> {
  if (isTauriRuntime()) {
    try {
      const parsed = JSON.parse(await tauriInvoke<string>('query_sources', { projectRoot }));
      return parsed?.result?.sources ?? [];
    } catch {
      return [];
    }
  }
  return [];
}

export async function openWorkspaceSourceLink(address: string): Promise<void> {
  const url = new URL(address);
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error('来源链接须以 http:// 或 https:// 开头');
  }
  const invoke = getTauriInvoke();
  if (invoke) await invoke<void>('open_source_url', { url: url.href });
  else window.open(url.href, '_blank', 'noopener,noreferrer');
}

export async function saveWorkspaceSource(
  projectRoot: string,
  source: WorkspaceSourceItem,
  previousAlias?: string,
): Promise<WorkspaceSourceItem[] | null> {
  if (isTauriRuntime()) {
    const parsed = JSON.parse(
      await tauriInvoke<string>('save_workspace_source', {
        projectRoot,
        sourceJson: JSON.stringify({ ...source, previousAlias, caller: 'desktop' }),
      }),
    );
    if (parsed.error) throw new Error(parsed.error.message);
    return parsed.result;
  }
  return null;
}

export async function removeWorkspaceSource(projectRoot: string, alias: string): Promise<void> {
  if (isTauriRuntime()) {
    const parsed = JSON.parse(await tauriInvoke<string>('remove_workspace_source', { projectRoot, alias }));
    if (parsed.error) throw new Error(parsed.error.message);
  }
}


export interface RegisteredWorkspace {
  id: string;
  name: string;
  path: string;
  folders?: string[];
  sources: WorkspaceSourceItem[];
}

function normalizeWorkspaces(rawList: unknown): RegisteredWorkspace[] {
  if (!Array.isArray(rawList) || !rawList.every((item): item is RegisteredWorkspace =>
    item && typeof item.path === 'string' && item.path.trim() && typeof item.id === 'string' && typeof item.name === 'string')) {
    throw new Error('工作区记录格式异常，请检查本地工作区文件。');
  }
  return rawList.map((w) => {
    const baseFolders = Array.isArray(w.folders) ? w.folders.filter((f) => typeof f === 'string' && f.trim()) : [];
    const folders = baseFolders.includes(w.path) ? baseFolders : [w.path, ...baseFolders];
    return { ...w, folders, sources: Array.isArray(w.sources) ? w.sources : [] };
  });
}

export async function pickWorkspaceDirectory(initialDir = ''): Promise<{ cancelled: boolean; path?: string; name?: string }> {
  const invoke = getTauriInvoke();
  if (!invoke) throw new Error('系统目录选择器需要桌面环境，请输入目录路径。');
  return JSON.parse(await invoke<string>('pick_workspace_directory', { initialDir }));
}

export async function validateWorkspaceDirectory(path: string): Promise<{ path: string; name: string }> {
  const invoke = getTauriInvoke();
  if (!invoke) throw new Error('请在桌面端确认本地目录。');
  return JSON.parse(await invoke<string>('validate_workspace_directory', { path }));
}

let registryBaseline: string | null = null;
export async function loadWorkspacesRegistry(): Promise<RegisteredWorkspace[]> {
  registryBaseline = null;
  if (isTauriRuntime()) {
    const raw = await tauriInvoke<string>('read_workspaces_registry');
    const saved = normalizeWorkspaces(JSON.parse(raw));
    registryBaseline = raw;
    return saved;
  }
  const raw = localStorage.getItem('quiteer-loom:workspaces') ?? '[]';
  const saved = normalizeWorkspaces(JSON.parse(raw));
  registryBaseline = raw;
  return saved;
}

export async function saveWorkspacesRegistry(list: RegisteredWorkspace[]): Promise<RegisteredWorkspace[]> {
  if (registryBaseline === null) throw new Error('请先重新读取工作区，再保存修改。');
  const jsonStr = JSON.stringify(list, null, 2);
  if (isTauriRuntime()) {
    const raw = await tauriInvoke<string>('write_workspaces_registry', { jsonStr, before: registryBaseline });
    const merged = normalizeWorkspaces(JSON.parse(raw));
    registryBaseline = raw;
    return merged;
  }
  localStorage.setItem('quiteer-loom:workspaces', jsonStr);
  registryBaseline = jsonStr;
  return list;
}


export interface FeishuProgress {
  stage: 'install' | 'setup' | 'authorize';
  url?: string;
  qr?: string;
}

export interface OperationEntry {
  id: string; action: string; project: string; target: string; at: number; caller: string;
  status: string; restorable: boolean; restoreUncertain?: boolean; parent?: string;
}
export async function operationHistory<T = unknown>(request: {
  action: 'list' | 'preview' | 'export-file' | 'restore' | 'remove';
  id?: string; project?: string; status?: string; search?: string; page?: number; token?: string; confirmed?: boolean;
}): Promise<T> {
  if (!isTauriRuntime()) throw new Error('请在桌面端查看本机操作记录。');
  return JSON.parse(await tauriInvoke<string>('manage_operation_history', { request: JSON.stringify(request) }));
}
export async function revealHistoryExport(path: string): Promise<void> {
  await tauriInvoke('reveal_history_export', { path });
}

export interface FeishuSessionState {
  loggedIn: boolean;
  cliInstalled?: boolean;
  cliInstallation?: { source: 'managed' | 'npm' | 'external'; executable: string } | null;
  error?: string;
  authMode?: 'lark-cli' | 'self-built' | 'oauth-qr';
  userName?: string;
  appId?: string;
}

type TaskCardData = { tasks: FeishuTaskSummary[]; tasklists: Array<{ guid: string; name: string }> };

export function readFeishuTasks(action: 'list', options: { tasklist?: string; status?: FeishuTaskStatus }): Promise<TaskCardData>;
export function readFeishuTasks(action: 'show', options: { taskGuid: string }): Promise<FeishuTaskDetail>;
export function readFeishuTasks(action: 'settings', options?: { allowComplete: boolean }): Promise<{ allowComplete: boolean }>;
export function readFeishuTasks(action: 'list' | 'show' | 'settings', options?: Record<string, unknown>): Promise<unknown> {
  return invokeFeishuTask(invoke => invoke<string>('feishu_tasks_read', { action, ...options }));
}

export function postFeishuTaskComment(taskGuid: string, comment: string): Promise<FeishuTaskComment> {
  return invokeFeishuTask(invoke => invoke<string>('feishu_tasks_comment', { taskGuid, comment }),
    '飞书未确认评论写入，请先核对评论再重试。');
}

async function invokeFeishuTask<T>(request: (invoke: TauriInternals['invoke']) => Promise<string>, invalidResponse?: string): Promise<T> {
  const invoke = getTauriInvoke();
  if (!invoke) throw new Error('请在桌面工作台中读取飞书任务。');
  let raw: string;
  try {
    raw = await request(invoke);
  } catch (error) {
    raw = String(error);
  }
  let result: FeishuTaskResult<T>;
  try {
    result = JSON.parse(raw);
  } catch {
    throw new Error(invalidResponse ?? raw);
  }
  if (!result.ok) throw new Error(result.error.message);
  return result.data;
}

export async function getFeishuSessionStatus(): Promise<FeishuSessionState> {
  if (isTauriRuntime()) {
    try {
      const parsed = JSON.parse(await tauriInvoke<string>('get_feishu_session_status'));
      return {
        loggedIn: Boolean(parsed.loggedIn),
        authMode: parsed.authMode ?? undefined,
        cliInstalled: parsed.cliInstalled,
        cliInstallation: parsed.cliInstallation,
        error: parsed.error ?? undefined,
        userName: parsed.userName ?? undefined,
        appId: parsed.appId ?? undefined,
      };
    } catch (error) {
      return { loggedIn: false, error: String(error) };
    }
  }
  return { loggedIn: false, error: '请在 Quiteer Loom 桌面端管理飞书连接。' };
}

export async function manageFeishuCli(request: { action: 'install' } | { action: 'uninstall'; expected: string }): Promise<{ removed?: boolean; executable?: string }> {
  if (!isTauriRuntime()) throw new Error('请在 Quiteer Loom 桌面端管理飞书 CLI。');
  return JSON.parse(await tauriInvoke<string>('manage_feishu_cli', {
    action: request.action,
    confirmed: request.action === 'uninstall',
    expected: request.action === 'uninstall' ? request.expected : null,
  }));
}

export async function startRealFeishuQrLogin(opts?: {
  mode?: 'self-built' | 'oauth';
  appId?: string;
  appSecret?: string;
  onProgress?: (progress: FeishuProgress) => void;
}): Promise<FeishuSessionState> {
  if (!isTauriRuntime()) {
    throw new Error('飞书连接配置需在桌面端运行时执行');
  }
  const progress = new Channel<string>(line => opts?.onProgress?.(JSON.parse(line)));
  const raw = await tauriInvoke<string>('start_feishu_qr_login', {
    progress,
    mode: opts?.mode ?? null,
    appId: opts?.appId ?? null,
    appSecret: opts?.appSecret ?? null,
  });
  const parsed = JSON.parse(raw) as {
    loggedIn?: boolean;
    authMode?: 'lark-cli' | 'self-built' | 'oauth-qr';
    userName?: string;
    appId?: string;
  };
  if (!parsed.loggedIn) {
    throw new Error('飞书授权或凭证校验未完成');
  }
  return {
    loggedIn: true,
    authMode: parsed.authMode,
    userName: parsed.userName || '飞书用户',
    appId: parsed.appId,
  };
}

export interface FeishuField {
  key: string;
  label: string;
  type: 'text' | 'number' | 'select' | 'multi' | 'date' | 'checkbox' | 'cell' | 'readonly';
  options?: string[];
}

export interface FeishuRow {
  id: string;
  values: Record<string, unknown>;
  stamp?: string;
}

export interface FeishuDocChild {
  title: string;
  nodeToken: string;
  objType: string;
  hasChild?: boolean;
  url: string;
}

export interface FeishuDocAttachment {
  fileToken: string;
  filename: string;
  mime?: string;
  size?: number;
  kind: 'file' | 'image';
  inlined?: boolean;
}

export interface FeishuTable {
  kind: 'bitable' | 'sheets' | 'docx' | 'doc';
  id: string;
  title: string;
  fields: FeishuField[];
  rows: FeishuRow[];
  content?: string;
  children?: FeishuDocChild[];
  attachments?: FeishuDocAttachment[];
}

async function feishuTableCall(action: string, url: string, payload: object, confirmed = false, projectRoot?: string): Promise<string> {
  if (!isTauriRuntime()) throw new Error('请在 Quiteer Loom 桌面端打开飞书表格。');
  return tauriInvoke<string>('feishu_table', { action, url, payload: JSON.stringify(payload), confirmed, projectRoot: projectRoot || null });
}

export async function listFeishuRows(url: string, projectRoot?: string): Promise<FeishuTable> {
  return JSON.parse(await feishuTableCall('list', url, {}, false, projectRoot));
}

export async function writeFeishuRow(action: 'create' | 'update' | 'delete', url: string, payload: {
  tableId: string; id?: string; fields?: Record<string, unknown>; stamp?: string;
}, confirmed = false, projectRoot?: string): Promise<void> {
  await feishuTableCall(action, url, payload, confirmed, projectRoot);
}

export async function logoutFeishu(): Promise<void> {
  await tauriInvoke<string>('logout_feishu_session');
}

export interface DbStats {
  path: string;
  sizeBytes: number;
  settingsCount: number;
  workspacesCount: number;
  telemetryCount: number;
  runtimeLogsCount: number;
  todosCount: number;
}

const pendingSettingPrefix = 'quiteer-loom:pending-setting:';
let settingWrites = Promise.resolve();
export async function dbGetAllSettings(): Promise<Record<string, string>> {
  await settingWrites;
  const invoke = getTauriInvoke();
  const saved: Record<string,string> = invoke ? JSON.parse(await invoke<string>('db_get_all_settings')) : {};
  for (const storageKey of Object.keys(localStorage)) {
    if (!storageKey.startsWith(pendingSettingPrefix)) continue;
    const key = storageKey.slice(pendingSettingPrefix.length);
    const value = localStorage.getItem(storageKey);
    if (value !== null) {
      saved[key] = value;
      if (invoke) await dbSetSetting(key, value);
    }
  }
  return saved;
}

export function dbSetSetting(key: string, value: string): Promise<void> {
  const storageKey = pendingSettingPrefix + key;
  localStorage.setItem(storageKey, value);
  const invoke = getTauriInvoke();
  if (!invoke) return Promise.resolve();
  const write = settingWrites.then(async () => {
    await invoke<void>('db_set_setting', { key, value });
    if (localStorage.getItem(storageKey) === value) localStorage.removeItem(storageKey);
  });
  settingWrites = write.catch(() => {});
  return write;
}

export async function dbSyncTelemetry(projectRoot: string, events: ActivityEvent[]): Promise<void> {
  if (!isTauriRuntime() || !events.length) return;
  try {
    await tauriInvoke<number>('db_sync_telemetry', { projectRoot, eventsJson: JSON.stringify(events) });
  } catch {
    // ignore
  }
}

export async function dbQueryTelemetryHistory(projectRoot?: string, limit = 100): Promise<ActivityEvent[]> {
  if (!isTauriRuntime()) return [];
  try {
    const parsed = JSON.parse(await tauriInvoke<string>('db_query_telemetry_history', { projectRoot: projectRoot || null, limit }));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export async function dbAppendRuntimeLog(
  projectRoot: string,
  level: string,
  source: string,
  message: string,
): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await tauriInvoke<void>('db_append_runtime_log', { projectRoot, level, source, message });
  } catch {
    // ignore
  }
}

export async function dbSyncTodos(projectRoot: string, todos: WorkspaceTodoItem[]): Promise<void> {
  if (!isTauriRuntime() || !projectRoot.trim()) return;
  try {
    await tauriInvoke<void>('db_sync_todos', { projectRoot, todosJson: JSON.stringify(todos) });
  } catch {
    // ignore
  }
}

export async function dbGetStats(): Promise<DbStats | null> {
  if (!isTauriRuntime()) return null;
  try {
    return JSON.parse(await tauriInvoke<string>('db_get_stats')) as DbStats;
  } catch {
    return null;
  }
}


export interface FileLockEntry {
  file: string;
  sessionId: string;
  caller: string;
  taskHint?: string;
  acquiredAt: string;
  expiresAt: number;
}

export interface BranchOverlapEntry {
  file: string;
  branches: string[];
}

export async function queryFileLocks(projectRoot: string): Promise<FileLockEntry[]> {
  if (isTauriRuntime()) {
    try {
      const parsed = JSON.parse(await tauriInvoke<string>('query_file_locks', { projectRoot }));
      return parsed?.result?.locks ?? [];
    } catch {
      return [];
    }
  }
  return [];
}

export async function unlockFileLock(projectRoot: string, file?: string, all = false): Promise<void> {
  if (isTauriRuntime()) {
    const reply = JSON.parse(await tauriInvoke<string>('unlock_file_lock', { projectRoot, file: file ?? null, all }));
    if (reply?.ok !== true || !Array.isArray(reply.result?.locks)) {
      throw new Error(reply?.error?.message ?? '未确认文件锁已释放');
    }
  }
}

export async function queryBranchOverlaps(projectRoot: string): Promise<{ files: BranchOverlapEntry[]; warnings: string[] }> {
  if (!projectRoot || !isTauriRuntime()) return { files: [], warnings: [] };
  try {
    const reply = JSON.parse(await tauriInvoke<string>('query_branch_overlaps', { projectRoot }));
    if (!Array.isArray(reply?.result?.overlappingFiles)) throw new Error(reply?.error?.message || '未收到扫描结果');
    return { files: reply.result.overlappingFiles, warnings: reply.result.warnings ?? [] };
  } catch (error) {
    return { files: [], warnings: ['无法扫描工作树：' + String(error)] };
  }
}

/** Reconcile the visible page with both local mutations and polled CLI changes. */
export function watchDisabledPlugin(active: () => { enabled: boolean } | undefined, redirect: () => void) {
  return watch(active, plugin => {
    if (plugin && !plugin.enabled) redirect();
  }, { flush: 'sync', immediate: true });
}

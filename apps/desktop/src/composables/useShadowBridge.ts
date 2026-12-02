import type {
  DaemonHealthResult,
  GetDiagnosticsResult,
  AgentTaskPacket,
  QuiteerPluginManifest,
  TaskPacketListItem,
  TelemetrySnapshot,
} from '@shadow/protocol';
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
  onQuickScan: () => void;
  onQuickSnapshot: () => void;
  onNavigate: (tab: string) => void;
}): Promise<() => void> {
  if (!isTauriRuntime()) return () => {};
  try {
    const { listen } = await import('@tauri-apps/api/event');
    const un1 = await listen('tray://quick-scan', () => handlers.onQuickScan());
    const un2 = await listen('tray://quick-snapshot', () => handlers.onQuickSnapshot());
    const un3 = await listen<string>('tray://navigate', (e) => handlers.onNavigate(e.payload));
    return () => {
      un1();
      un2();
      un3();
    };
  } catch {
    return () => {};
  }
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
        typecheck: { name: 'ts7', active: true, status: 'ready', detail: '@vue/content-mapper' },
      },
      summary: {
        totalFiles: 1,
        errorCount: 0,
        warningCount: 1,
        infoCount: 0,
        bySource: { oxlint: 1, oxfmt: 0, ts7: 0, 'vue-tsc': 0 },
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
        bySource: { oxlint: 1, oxfmt: 0, ts7: 0, 'vue-tsc': 0 },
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
        typecheck: { name: 'ts7', active: true, status: 'ready' },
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
  await invoke<string>('trigger_lint', { projectRoot, files: [] });
}

export async function detectInstalledAgents(): Promise<Record<AgentAdapterId, boolean>> {
  const invoke = getTauriInvoke();
  if (!invoke) {
    return { 'claude-code': false, antigravity: true, codex: true, cursor: false };
  }
  const raw = await invoke<string>('detect_installed_agents');
  return JSON.parse(raw) as Record<AgentAdapterId, boolean>;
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

export async function scanListeningPorts(): Promise<ListeningPortEntry[]> {
  const invoke = getTauriInvoke();
  if (!invoke) {
    return [
      { command: 'node', pid: 41205, port: 5173, address: '127.0.0.1:5173' },
      { command: 'Electron', pid: 41240, port: 9222, address: '127.0.0.1:9222' },
    ];
  }
  const raw = await invoke<string>('scan_listening_ports');
  return JSON.parse(raw) as ListeningPortEntry[];
}

export async function killProcessByPid(pid: number): Promise<void> {
  const invoke = getTauriInvoke();
  if (!invoke) return;
  await invoke<string>('kill_process', { pid });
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
  if (!invoke) {
    return [
      { path: projectRoot, branch: 'main' },
      { path: `${projectRoot}-ai-refactor`, branch: 'feat/ai-refactor' },
    ];
  }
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
  const parsed = JSON.parse(raw) as { refName: string; sha: string };
  return { refName: parsed.refName, label, sha: parsed.sha.slice(0, 7) };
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
  const parsed = JSON.parse(raw) as { ok: boolean; result?: { removedVersions: number[]; freedBytes: number; remainingCount: number } };
  return parsed.result ?? { removedVersions: [], freedBytes: 0, remainingCount: 0 };
}


export async function popoutModuleWindow(
  moduleId: string,
  title: string,
  projectRoot: string,
): Promise<void> {
  const invoke = getTauriInvoke();
  if (invoke) {
    await invoke<string>('open_module_popout', { moduleId, title, projectRoot });
    return;
  }
  // 浏览器预览模式降级：打开新窗口并通过 BroadcastChannel 联动回归
  const url = `${window.location.pathname}?popout=${encodeURIComponent(moduleId)}&project=${encodeURIComponent(projectRoot)}`;
  window.open(url, `quiteer-popout-${moduleId}`, 'width=960,height=680');
}

export async function dockBackModuleWindow(moduleId: string): Promise<void> {
  const invoke = getTauriInvoke();
  if (invoke) {
    await invoke<void>('dock_back_to_main', { moduleId });
    return;
  }
  try {
    const ch = new BroadcastChannel('quiteer-loom-windows');
    ch.postMessage({ type: 'dock-back', moduleId });
    ch.close();
  } catch {
    // ignore
  }
  window.close();
}

export async function listenWindowDockBack(
  onDockBack: (moduleId: string) => void,
): Promise<() => void> {
  if (isTauriRuntime()) {
    try {
      const { listen } = await import('@tauri-apps/api/event');
      const un = await listen<string>('window://dock-back', (e) => onDockBack(e.payload));
      return () => un();
    } catch {
      return () => {};
    }
  }
  try {
    const ch = new BroadcastChannel('quiteer-loom-windows');
    ch.onmessage = (ev) => {
      if (ev.data?.type === 'dock-back' && ev.data?.moduleId) {
        onDockBack(ev.data.moduleId);
      }
    };
    return () => ch.close();
  } catch {
    return () => {};
  }
}


export interface TodoAttachmentItem {
  id: string;
  name: string;
  mimeType: string;
  sha256: string;
  path: string;
  sizeBytes: number;
  createdAt: string;
  previewUrl?: string;
}

export interface TodoAttachmentUpload {
  name?: string;
  mimeType: string;
  dataBase64: string;
}

export interface WorkspaceTodoItem {
  id: string;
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
  if (isTauriRuntime()) {
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      const raw = await invoke<string>('query_todos', { projectRoot });
      const parsed = JSON.parse(raw);
      return parsed?.result?.todos ?? [];
    } catch {
      return [];
    }
  }
  return [];
}

export async function createWorkspaceTodo(
  projectRoot: string,
  payload: {
    title: string;
    note?: string;
    contentHtml?: string;
    attachments?: TodoAttachmentUpload[];
    priority?: 'high' | 'normal';
  },
): Promise<WorkspaceTodoItem | null> {
  if (isTauriRuntime()) {
    const { invoke } = await import('@tauri-apps/api/core');
    const raw = await invoke<string>('create_todo', {
      projectRoot,
      title: payload.title,
      note: payload.note ?? null,
      contentHtml: payload.contentHtml ?? null,
      attachmentsJson: payload.attachments?.length ? JSON.stringify(payload.attachments) : null,
      priority: payload.priority ?? 'normal',
    });
    const parsed = JSON.parse(raw);
    if (parsed?.error) {
      throw new Error(parsed.error.message || JSON.stringify(parsed.error));
    }
    return parsed?.result ?? null;
  }
  return null;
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
    priority?: 'high' | 'normal';
    status?: 'pending' | 'in-progress' | 'done';
  },
): Promise<WorkspaceTodoItem | null> {
  if (isTauriRuntime()) {
    const { invoke } = await import('@tauri-apps/api/core');
    const raw = await invoke<string>('edit_todo', {
      projectRoot,
      id: payload.id,
      title: payload.title ?? null,
      note: payload.note ?? null,
      contentHtml: payload.contentHtml ?? null,
      attachmentsJson: payload.attachments?.length ? JSON.stringify(payload.attachments) : null,
      keepAttachmentIdsJson: payload.keepAttachmentIds ? JSON.stringify(payload.keepAttachmentIds) : null,
      priority: payload.priority ?? null,
      status: payload.status ?? null,
    });
    const parsed = JSON.parse(raw);
    if (parsed?.error) {
      throw new Error(parsed.error.message || JSON.stringify(parsed.error));
    }
    return parsed?.result ?? null;
  }
  return null;
}

export async function removeWorkspaceTodoItem(projectRoot: string, id: string): Promise<void> {
  if (isTauriRuntime()) {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke<string>('remove_todo', { projectRoot, id });
  }
}


export interface RuntimePrereqs {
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
      const { invoke } = await import('@tauri-apps/api/core');
      return JSON.parse(await invoke<string>('detect_runtime_prereqs')) as RuntimePrereqs;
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
  const checkedAt = new Date().toLocaleTimeString();
  if (isTauriRuntime()) {
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      const parsed = JSON.parse(await invoke<string>('run_startup_self_check')) as {
        ok: boolean;
        items: StartupSelfCheckItem[];
      };
      return { ok: parsed.ok, checkedAt, items: parsed.items };
    } catch {
      // fallback
    }
  }
  return {
    ok: true,
    checkedAt,
    items: [
      { id: 'cli', label: 'Rust shadow-check', ok: true, detail: 'Sidecar 就绪' },
      { id: 'toolchain', label: '内置守护进程与 Oxlint', ok: true, detail: '已随包内置' },
      { id: 'cache', label: '影子缓存可写性', ok: true, detail: '~/.cache/shadow-toolchain 可写' },
      { id: 'runners', label: '外部运行器 (npx/uvx)', ok: true, detail: 'npx=就绪, uvx=按需' },
    ],
  };
}


export type WorkspaceSourceKind = 'feishu-table' | 'lanhu' | 'mastergo' | 'custom';

export interface WorkspaceSourceItem {
  alias: string;
  label: string;
  kind: WorkspaceSourceKind;
  pluginId: string;
  url: string;
  releaseVersion: string;
}

export async function pullWorkspaceSource(projectRoot: string, alias: string): Promise<void> {
  const { invoke } = await import('@tauri-apps/api/core');
  const raw = await invoke<string>('pull_workspace_source', { projectRoot, alias });
  const response = JSON.parse(raw);
  if (response.error || !response.result?.packet) {
    throw new Error(response.error?.message ?? '拉取完成后未找到任务包');
  }
}

export async function queryWorkspaceSources(projectRoot: string): Promise<WorkspaceSourceItem[]> {
  if (isTauriRuntime()) {
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      const parsed = JSON.parse(await invoke<string>('query_sources', { projectRoot }));
      return parsed?.result?.sources ?? [];
    } catch {
      return [];
    }
  }
  return [];
}

export async function saveWorkspaceSource(
  projectRoot: string,
  source: WorkspaceSourceItem,
): Promise<WorkspaceSourceItem[] | null> {
  if (isTauriRuntime()) {
    const { invoke } = await import('@tauri-apps/api/core');
    const parsed = JSON.parse(
      await invoke<string>('save_workspace_source', {
        projectRoot,
        sourceJson: JSON.stringify(source),
      }),
    );
    if (parsed.error) throw new Error(parsed.error.message);
    return parsed.result;
  }
  return null;
}

export async function removeWorkspaceSource(projectRoot: string, alias: string): Promise<void> {
  if (isTauriRuntime()) {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke<string>('remove_workspace_source', { projectRoot, alias });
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
  if (!Array.isArray(rawList)) return [];
  return rawList
    .filter((w): w is RegisteredWorkspace => Boolean(w && typeof w === 'object' && typeof (w as RegisteredWorkspace).path === 'string'))
    .map((w) => {
      const baseFolders = Array.isArray(w.folders) ? w.folders.filter((f) => typeof f === 'string' && f.trim()) : [];
      const folders = baseFolders.includes(w.path) ? baseFolders : [w.path, ...baseFolders];
      return {
        ...w,
        folders,
        sources: Array.isArray(w.sources) ? w.sources : [],
      };
    });
}

export async function pickWorkspaceDirectory(): Promise<{ cancelled: boolean; path?: string; name?: string }> {
  if (isTauriRuntime()) {
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      return JSON.parse(await invoke<string>('pick_workspace_directory'));
    } catch {
      return { cancelled: true };
    }
  }
  return { cancelled: true };
}

export async function loadWorkspacesRegistry(): Promise<RegisteredWorkspace[]> {
  if (isTauriRuntime()) {
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      const raw = await invoke<string>('read_workspaces_registry');
      return normalizeWorkspaces(JSON.parse(raw));
    } catch {
      return [];
    }
  }
  try {
    const raw = localStorage.getItem('quiteer-loom:workspaces');
    if (raw) {
      return normalizeWorkspaces(JSON.parse(raw));
    }
  } catch {
    // ignore
  }
  return [];
}

export async function saveWorkspacesRegistry(list: RegisteredWorkspace[]): Promise<void> {
  const jsonStr = JSON.stringify(list, null, 2);
  try {
    localStorage.setItem('quiteer-loom:workspaces', jsonStr);
  } catch {
    // ignore
  }
  if (isTauriRuntime()) {
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      await invoke<string>('write_workspaces_registry', { jsonStr });
    } catch {
      // ignore
    }
  }
}


export interface FeishuSessionState {
  loggedIn: boolean;
  authMode?: 'lark-cli' | 'self-built' | 'oauth-qr';
  userName?: string;
  appId?: string;
}

export async function getFeishuSessionStatus(): Promise<FeishuSessionState> {
  if (isTauriRuntime()) {
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      const parsed = JSON.parse(await invoke<string>('get_feishu_session_status'));
      return {
        loggedIn: Boolean(parsed.loggedIn),
        authMode: parsed.authMode ?? undefined,
        userName: parsed.userName ?? undefined,
        appId: parsed.appId ?? undefined,
      };
    } catch {
      // ignore
    }
  }
  return { loggedIn: false };
}

export async function startRealFeishuQrLogin(opts?: {
  mode?: 'self-built' | 'oauth';
  appId?: string;
  appSecret?: string;
}): Promise<FeishuSessionState> {
  if (!isTauriRuntime()) {
    throw new Error('飞书连接配置需在桌面端运行时执行');
  }
  const { invoke } = await import('@tauri-apps/api/core');
  const raw = await invoke<string>('start_feishu_qr_login', {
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

export async function logoutFeishu(): Promise<void> {
  const { invoke } = await import('@tauri-apps/api/core');
  await invoke<string>('logout_feishu_session');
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

export async function dbGetAllSettings(): Promise<Record<string, string>> {
  if (!isTauriRuntime()) return {};
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    return JSON.parse(await invoke<string>('db_get_all_settings')) as Record<string, string>;
  } catch {
    return {};
  }
}

export async function dbSetSetting(key: string, value: string): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke<void>('db_set_setting', { key, value });
  } catch {
    // ignore
  }
}

export async function dbSyncTelemetry(projectRoot: string, events: TelemetryEvent[]): Promise<void> {
  if (!isTauriRuntime() || !events.length) return;
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke<number>('db_sync_telemetry', { projectRoot, eventsJson: JSON.stringify(events) });
  } catch {
    // ignore
  }
}

export async function dbQueryTelemetryHistory(projectRoot?: string, limit = 100): Promise<TelemetryEvent[]> {
  if (!isTauriRuntime()) return [];
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    const parsed = JSON.parse(await invoke<string>('db_query_telemetry_history', { projectRoot: projectRoot || null, limit }));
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
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke<void>('db_append_runtime_log', { projectRoot, level, source, message });
  } catch {
    // ignore
  }
}

export async function dbSyncTodos(projectRoot: string, todos: WorkspaceTodoItem[]): Promise<void> {
  if (!isTauriRuntime() || !projectRoot.trim()) return;
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke<void>('db_sync_todos', { projectRoot, todosJson: JSON.stringify(todos) });
  } catch {
    // ignore
  }
}

export async function dbGetStats(): Promise<DbStats | null> {
  if (!isTauriRuntime()) return null;
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    return JSON.parse(await invoke<string>('db_get_stats')) as DbStats;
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
      const { invoke } = await import('@tauri-apps/api/core');
      const parsed = JSON.parse(await invoke<string>('query_file_locks', { projectRoot }));
      return parsed?.result?.locks ?? [];
    } catch {
      return [];
    }
  }
  return [];
}

export async function unlockFileLock(projectRoot: string, file?: string, all = false): Promise<void> {
  if (isTauriRuntime()) {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke<string>('unlock_file_lock', { projectRoot, file: file ?? null, all });
  }
}

export async function queryBranchOverlaps(projectRoot: string): Promise<BranchOverlapEntry[]> {
  if (isTauriRuntime()) {
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      const parsed = JSON.parse(await invoke<string>('query_branch_overlaps', { projectRoot }));
      return parsed?.result?.overlappingFiles ?? [];
    } catch {
      return [];
    }
  }
  return [];
}

export type ShadowEngineAction = 'run_shadow_build' | 'start_shadow_dev' | 'stop_shadow_dev' | 'get_runtime_logs';

export async function runShadowEngine(projectRoot: string, action: ShadowEngineAction): Promise<string> {
  const invoke = getTauriInvoke();
  if (!invoke) throw new Error('请在桌面应用中连接项目后运行');
  const reply = JSON.parse(await invoke<string>('run_shadow_engine', { projectRoot, action }));
  if (!reply.ok) throw new Error(reply.error?.message ?? '影子引擎调用失败');
  return reply.result.compactText;
}

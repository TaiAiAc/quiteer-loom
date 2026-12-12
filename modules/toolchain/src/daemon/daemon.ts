import lockfile from 'proper-lockfile';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  AgentCaller,
  DaemonHealthResult,
  GetDiagnosticsParams,
  GetDiagnosticsResult,
  TriggerLintParams,
  TriggerLintResult,
  TypecheckFreshness,
} from '@shadow/protocol';
import { inspectProjectContext } from '../context/project-context.js';
import { feishuTaskMethods, PluginError, type FeishuTaskOperation, type FeishuTaskResult } from '@shadow/protocol';
import { formatDiagnosticsCompact } from '../diagnostics/formatter.js';
import { DiagnosticsStore } from '../diagnostics/store.js';
import { IpcServer } from '../ipc/server.js';
import { FEISHU_PLUGIN_ID, openWorkspaceFeishuTaskRequest } from '../plugins/feishu-adapter.js';
import { PluginMarket, pluginFailure } from '../plugins/market.js';
import { FRONTEND_DIAGNOSTICS_ID, isFrontendConfig, loadFrontendDiagnostics } from '../plugins/frontend-diagnostics-adapter.js';
import { TelemetryTracker } from '../telemetry/tracker.js';
import { analyzeFileImpact } from '../tools/file-impact.js';
import { checkIpcBridge } from '../tools/ipc-bridge.js';
import { getTaskPacket, listTaskPackets, manageTaskVersion } from '../tools/task-packet.js';
import { addWorkspaceTodo, deleteWorkspaceTodo, editWorkspaceTodo, formatTodosCompact, listWorkspaceTodos, resolveTodoWorkspace, updateWorkspaceTodoStatus, type TodoAttachmentInput, type TodoPriority, type TodoStatus } from '../tools/todos.js';
import { generateRepoMap, readCodeSkeleton } from '../tools/repo-map.js';
import { parsePorcelainV1Z } from '../tools/git-porcelain.js';
import { generateReleaseNotes } from '../tools/release-notes.js';
import { closeDocumentLogins, type LoginAction } from '../tools/document-session.js';
import { promptSource, sourceCatalog } from '../tools/source-awareness.js';
import { deleteConfiguredSource, formatSourcesCompact, manageDocumentLogin, manageLanhuCatalog, listConfiguredSources, pullConfiguredSource, reportBackConfiguredSource, reportBackParams, saveConfiguredSource, type ConfiguredDataSource } from '../tools/sources-registry.js';
import { ShadowWorkspace } from '../workspace/shadow-workspace.js';
import { projectContext, traceOperation } from '../../runtime/operation-history.mjs';

export interface DaemonOptions {
  projectRoot: string;
  cacheBaseDir?: string;
  enableLint?: boolean;
  enableTypecheck?: boolean;
  enableWatcher?: boolean;
  oxlintBinary?: string;
  ts7Binary?: string;
  vueTscBinary?: string;
}

const DIAGNOSTICS_LIFECYCLE_COMMANDS = new Set([
  'plugin_enable', 'plugin_disable', 'plugin_config_set', 'plugin_cache_clear', 'plugin_restart', 'plugin_recover',
]);

const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  '.cache',
  '.turbo',
  '.nuxt',
  '.next',
  '.output',
  '.vite',
  '.venv',
  'venv',
  '__pycache__',
  'graphify-out',
]);

const OUTPUT_DIR_NAMES = new Set(['dist', 'dist-electron', 'out', 'build', 'target', 'coverage']);

// Only ask Git at ambiguous directory boundaries, never once per changed source file.
export function createWatchFilter(projectRoot: string): (relative: string) => boolean {
  const ignoredOutputs = new Map<string, boolean>();
  return relative => {
    const parts = relative.split(/[/\\]/);
    for (let i = 0; i < parts.length; i++) {
      const name = parts[i];
      if (IGNORED_DIRS.has(name) || /^\.(?:venv|screenshots|eb-tmp|electron-signing|idea|vscode|agents|claude|codex|mastergo|workbuddy)/i.test(name)) return true;
      if (!OUTPUT_DIR_NAMES.has(name)) continue;
      const dir = parts.slice(0, i + 1).join('/');
      let ignored = ignoredOutputs.get(dir);
      if (ignored === undefined) {
        const excluded = spawnSync('git', ['check-ignore', '-q', '--', dir + '/'], { cwd: projectRoot, stdio: 'ignore' });
        // Git can ignore a directory containing force-added source. A tracked descendant wins.
        const tracked = spawnSync('git', ['--literal-pathspecs', 'ls-files', '--error-unmatch', '--', dir], { cwd: projectRoot, stdio: 'ignore' });
        ignored = tracked.status !== 0 && (excluded.status !== 1 || !parts.slice(0, i).includes('src'));
        ignoredOutputs.set(dir, ignored);
      }
      if (ignored) return true;
    }
    return false;
  };
}

/**
 * Quiteer Loom 后台守护进程主控制器：
 * 编排影子工作区、双引擎监听、内存诊断池、AI 托管可观测遥测与 IPC 服务。
 */
export class ShadowToolchainDaemon {
  public readonly workspace: ShadowWorkspace;
  public readonly store: DiagnosticsStore;
  public readonly telemetry: TelemetryTracker;
  private unlock?: () => Promise<void>;
  private readonly options: DaemonOptions;
  private readonly ipcServer: IpcServer;
  private pluginMarket?: PluginMarket;
  private frontendDiagnostics?: InstanceType<Awaited<ReturnType<typeof loadFrontendDiagnostics>>['FrontendDiagnostics']>;
  private frontendError?: string;
  private frontendQueue = Promise.resolve();
  private readonly promptSources = new Map<string, string>();
  private watcherClose: (() => Promise<void>) | null = null;
  private configReloadTimer: NodeJS.Timeout | null = null;
  private startedAt = 0;
  private running = false;

  private get market(): PluginMarket {
    return this.pluginMarket ??= new PluginMarket(this.workspace, undefined, {
      forceDefault: this.options.enableLint === true || this.options.enableTypecheck === true ||
        Boolean(this.options.oxlintBinary || this.options.ts7Binary || this.options.vueTscBinary),
      doctor: () => this.frontendDiagnostics?.doctor() ?? [{
        key: 'runtime', label: 'Frontend diagnostics', status: this.frontendError && this.frontendError !== 'Frontend diagnostics circuit is open.' ? 'fail' : 'warn',
        detail: this.frontendError ?? 'Frontend diagnostics are disabled for this workspace.',
      }],
    });
  }

  constructor(options: DaemonOptions) {
    this.options = options;
    this.workspace = new ShadowWorkspace(options.projectRoot, options.cacheBaseDir);
    this.store = new DiagnosticsStore(this.workspace.paths.projectRoot);
    this.telemetry = new TelemetryTracker();
    const actions: Record<string, string> = { create_snapshot: '创建 Git 快照',
      trigger_lint: '执行增量检查', manage_task_version: '管理任务包版本', acquire_file_locks: '申请文件锁',
      release_file_locks: '释放文件锁' };
    const ctx = projectContext(this.workspace.paths.projectRoot, options.cacheBaseDir);
    this.ipcServer = new IpcServer(this.workspace.paths.socketPath, (method, raw, run) => {
      if (!actions[method]) return run();
      const params = (raw || {}) as { taskId?: string; action?: string; version?: number; label?: string };
      const target = [params.taskId, params.action, params.version, params.label].filter(Boolean).join(' ');
      return traceOperation(ctx, actions[method], target, run);
    });
    this.registerIpcHandlers();
  }

  public async start(): Promise<DaemonHealthResult> {
    if (this.running) {
      return this.getHealth();
    }

    fs.mkdirSync(this.workspace.paths.rootDir, {recursive: true});
    this.unlock = await lockfile.lock(this.workspace.paths.rootDir);
    try {
      return await this.startOwned();
    } catch (err) {
      if (this.running) await this.stop();
      else await this.unlock();
      throw err;
    }
  }

  private async startOwned(): Promise<DaemonHealthResult> {
    this.startedAt = Date.now();
    this.workspace.ensureInitialized();

    await this.startFrontendDiagnostics();
    try {
      await this.ipcServer.start();
    } catch (error) {
      this.frontendDiagnostics?.stop();
      throw error;
    }
    this.running = true;
    this.workspace.writePid(process.pid);

    await this.syncFrontendWatcher();

    return this.getHealth();
  }

  public async stop(): Promise<void> {
    if (!this.running) return;
    this.running = false;

    if (this.configReloadTimer) {
      clearTimeout(this.configReloadTimer);
      this.configReloadTimer = null;
    }
    if (this.watcherClose) {
      await this.watcherClose();
      this.watcherClose = null;
    }

    this.pluginMarket?.runtime.abortActive();
    await closeDocumentLogins(this.workspace);
    await this.frontendQueue;
    this.frontendDiagnostics?.stop();
    this.frontendDiagnostics = undefined;
    await this.ipcServer.stop();
    this.workspace.clearPid();
    await this.unlock?.();
    this.unlock = undefined;
  }

  private async startFrontendDiagnostics(): Promise<void> {
    this.frontendError = undefined;
    if (this.options.enableLint === false && this.options.enableTypecheck === false) return;
    try {
      const settings = this.market.frontendSettings();
      if (!settings) return;
      await this.market.runtime.execute(FRONTEND_DIAGNOSTICS_ID, 'start', 'daemon', async ctx => {
        const { FrontendDiagnostics, createDiagnosticsWorkspace } = await loadFrontendDiagnostics();
        ctx.signal.throwIfAborted();
        const workspace = createDiagnosticsWorkspace(this.workspace.paths.projectRoot, ctx.cachePath);
        const engine = new FrontendDiagnostics(workspace, this.store, {
          ...this.options,
          enableLint: this.options.enableLint !== false && settings.config.lintEnabled !== false,
          enableTypecheck: this.options.enableTypecheck !== false && settings.config.typecheckEnabled !== false,
        });
        this.frontendDiagnostics = engine;
        ctx.signal.addEventListener('abort', () => engine.stop(), { once: true });
        await engine.start();
      });
    } catch (error) {
      this.frontendDiagnostics?.stop();
      this.frontendDiagnostics = undefined;
      this.frontendError = error instanceof Error ? error.message : String(error);
    }
  }

  private async stopIneligibleFrontend(): Promise<void> {
    if (!this.frontendDiagnostics) return;
    const { status } = this.market.runtime.state(FRONTEND_DIAGNOSTICS_ID, 0);
    if (status === 'disabled' || status === 'circuit_open') {
      this.frontendDiagnostics.stop();
      this.frontendDiagnostics = undefined;
      if (status === 'circuit_open') this.frontendError = 'Frontend diagnostics circuit is open.';
      await this.syncFrontendWatcher();
    }
  }

  private async runFrontendLint(params: TriggerLintParams): Promise<TriggerLintResult> {
    const engine = this.frontendDiagnostics;
    let result: TriggerLintResult | undefined;
    if (engine) {
      try {
        return await this.market.runtime.execute(FRONTEND_DIAGNOSTICS_ID, 'lint', params.caller ?? 'cli', async ctx => {
          const abort = () => engine.stop();
          ctx.signal.addEventListener('abort', abort, { once: true });
          try {
            result = await engine.lintFiles(params.files);
            if (result.lintFailure) throw new PluginError('PLUGIN_CALL_FAILED', result.lintFailure);
            return result;
          } finally {
            ctx.signal.removeEventListener('abort', abort);
          }
        });
      } catch (error) {
        await this.stopIneligibleFrontend();
        return result ?? { scannedFiles: [], durationMs: 0, lintFailure: error instanceof Error ? error.message : String(error) };
      }
    }
    return { scannedFiles: [], durationMs: 0, lintFailure: this.diagnosticStates().lint.detail ?? 'Oxlint is unavailable' };
  }

  private queueFrontend<T>(operation: () => Promise<T>): Promise<T> {
    const task = this.frontendQueue.then(operation);
    this.frontendQueue = task.then(() => undefined, () => undefined);
    return task;
  }

  private diagnosticStates(): DaemonHealthResult['engines'] {
    const fallback = (name: string) => ({
      name, active: false, status: this.frontendError ? 'error' as const : 'disabled' as const,
      detail: this.frontendError ?? 'Frontend diagnostics plugin is disabled or unavailable',
    });
    return this.frontendDiagnostics?.states() ?? { lint: fallback('oxlint'), typecheck: fallback('ts7') };
  }

  public getHealth(): DaemonHealthResult {
    return {
      pid: process.pid,
      runtimePath: fileURLToPath(import.meta.url),
      ipcMethods: this.ipcServer.registeredMethods(),
      lanhuCatalogActions: ['get', 'sync', 'select', 'pull', 'refresh', 'enqueue', 'enqueue-refresh', 'retry-failed', 'cancel', 'page'],
      projectRoot: this.workspace.paths.projectRoot,
      projectHash: this.workspace.paths.projectHash,
      shadowDir: this.workspace.paths.rootDir,
      socketPath: this.workspace.paths.socketPath,
      uptimeMs: this.startedAt > 0 ? Date.now() - this.startedAt : 0,
      engines: this.diagnosticStates(),
      summary: this.store.summarize(),
    };
  }

  private lockWorkspace(cachePath: string) {
    const legacy = path.join(this.workspace.paths.rootDir, 'locks.json');
    const destination = path.join(cachePath, 'locks.json');
    const info = fs.lstatSync(legacy, { throwIfNoEntry: false });
    if (info) {
      if (!info.isFile() || info.nlink !== 1 || fs.existsSync(destination)) {
        throw new PluginError('PLUGIN_STORAGE_UNSAFE', 'Cannot migrate Git file leases safely.');
      }
      fs.renameSync(legacy, destination);
    }
    return { paths: { rootDir: cachePath, projectRoot: this.workspace.paths.projectRoot } };
  }

  private registerIpcHandlers(): void {
    this.ipcServer.register('health', () => this.getHealth());
    this.ipcServer.register('plugin_command', async (raw) => {
      try {
        const { id, command } = (raw ?? {}) as { id?: string; command?: string };
        if (id !== FRONTEND_DIAGNOSTICS_ID || !DIAGNOSTICS_LIFECYCLE_COMMANDS.has(command ?? '')) {
          const result = await this.market.command(raw);
          await this.stopIneligibleFrontend();
          return result;
        }
        return await this.queueFrontend(async () => {
          if (command === 'plugin_cache_clear') {
            this.frontendDiagnostics?.stop();
            this.frontendDiagnostics = undefined;
          }
          const result = await this.market.command(raw);
          if (result.ok || result.toggle?.workspaceUpdated || command === 'plugin_cache_clear') {
            this.frontendDiagnostics?.stop();
            this.frontendDiagnostics = undefined;
            if (this.running) await this.startFrontendDiagnostics();
            await this.syncFrontendWatcher();
          }
          if (result.ok && this.frontendError) {
            const failure = pluginFailure(new PluginError('PLUGIN_RUNTIME_UNAVAILABLE', this.frontendError));
            return { ...failure, toggle: result.toggle };
          }
          return result;
        });
      } catch (error) {
        return pluginFailure(error);
      }
    });
    this.ipcServer.register('feishu_table_command', (raw) => this.market.feishuTable(raw));

    const getDiagnostics = async (rawParams: unknown) => {
      const t0 = Date.now();
      const params = (rawParams ?? {}) as GetDiagnosticsParams;
      const engines = this.diagnosticStates();
      const requestedTypecheck = params.sources?.some(source => source === 'ts7' || source === 'vue-tsc');
      const unavailableTypecheck = {
        status: 'checker_unavailable' as const,
        detail: engines.typecheck.detail ?? 'TypeScript checking is not enabled',
      };
      const checksLint = (!params.files?.length || params.files.some(file => /\.(?:[cm]?[jt]s|[jt]sx|vue)$/i.test(file)))
        && (!params.sources?.length || params.sources.includes('oxlint'));
      let remaining = params.freshTimeoutMs;
      if (params.fresh && checksLint && !params.files?.length && !params.lintFailure && this.options.enableLint !== false) {
        remaining = await this.frontendDiagnostics?.waitForInitialLint(remaining);
      }
      const checked: TypecheckFreshness | undefined = params.fresh
        ? await this.frontendDiagnostics?.getFreshness(params.files, remaining) ?? unavailableTypecheck
        : requestedTypecheck && this.options.enableTypecheck !== false &&
            (!this.frontendDiagnostics || ['disabled', 'error'].includes(engines.typecheck.status))
          ? unavailableTypecheck
          : undefined;
      let lintFailure = params.lintFailure;
      if (lintFailure == null && checksLint && this.options.enableLint !== false) {
        if (this.frontendDiagnostics && (params.fresh || ['disabled', 'error'].includes(engines.lint.status))) {
          lintFailure = this.frontendDiagnostics.getLintFailure(params.files);
        } else if (!this.frontendDiagnostics) {
          lintFailure = engines.lint.detail;
        }
      }
      const matched = this.store.query({
        files: params.files,
        severities: params.severities,
        sources: params.sources,
        maxItems: 0,
      });
      const allMatched = lintFailure ? matched.filter(d => d.source !== 'oxlint') : matched;
      const typecheckFreshness = checked && 'detail' in checked && !checked.diagnosticsCurrent
        ? {
            ...checked,
            lintErrorCount: allMatched.filter((d) =>
              d.severity === 'error' && d.source === 'oxlint',
            ).length,
          }
        : checked;
      const maxItems = params.maxItems ?? 100;
      const sliced = maxItems > 0 ? allMatched.slice(0, maxItems) : allMatched;
      const summary = this.store.summarize(allMatched);
      let compactText =
        params.includeCompactText === false
          ? ''
          : formatDiagnosticsCompact(sliced, {
              totalBeforeTruncation: allMatched.length,
            });

      if (typecheckFreshness && 'detail' in typecheckFreshness && compactText === 'OK: 0 diagnostics') {
        compactText = `Typecheck incomplete (${typecheckFreshness.status}): ${typecheckFreshness.detail}`;
      }

      if (lintFailure && params.includeCompactText !== false) {
        const message = `Lint incomplete: ${lintFailure}`;
        compactText = compactText === 'OK: 0 diagnostics' ? message : `${compactText}\n${message}`;
      }

      // 被动提醒机制：仅在当前 0 错误（Agent 空闲可收尾）且存在工作区待办时，附带 1 行极简提示
      if (params.includeCompactText !== false && params.caller !== 'desktop' && !lintFailure && summary.errorCount === 0 &&
          (!typecheckFreshness || !('detail' in typecheckFreshness))) {
        try {
          const pendingTodos = listWorkspaceTodos(this.workspace, 'pending');
          if (pendingTodos.length > 0) {
            compactText += `\n[Workspace Todos: ${pendingTodos.length} pending — run \`shadow-check todo\` and ask the user if they want to handle them next]`;
          }
        } catch (error) {
          compactText += `\n[Workspace Todos: ${String(error)}]`;
        }
      }

      // 非桌面端轮询时记入 AI 调用轨迹，确保驾驶舱真实反映 Agent 使用情况
      if (params.caller !== 'desktop') {
        // Presentation filters cannot establish that a previously seen error was fixed.
        const observed = params.sources || params.severities
          ? this.store.query({ files: params.files, maxItems: 0 })
          : allMatched;
        const counts = this.store.summarize(observed);
        this.telemetry.record({
          caller: params.caller ?? 'hook-cli',
          tool: 'get_diagnostics',
          files: params.files,
          diagnosticFiles: params.files?.map(file => this.store.normalizeFilePath(file)),
          durationMs: Date.now() - t0,
          diagnostics: lintFailure || (checked && 'detail' in checked && !checked.diagnosticsCurrent)
            ? undefined : observed,
          errorCount: counts.errorCount,
          warningCount: counts.warningCount,
          compactTextLength: compactText.length,
        });
      }

      const result: GetDiagnosticsResult = {
        summary,
        diagnostics: sliced,
        compactText,
        ...(lintFailure ? { lintFailure } : {}),
        ...(typecheckFreshness ? { typecheckFreshness } : {}),
        engineStatus: this.diagnosticStates(),
      };
      return result;
    };
    this.ipcServer.register('get_diagnostics', getDiagnostics);

    const triggerLint = async (rawParams: unknown) => {
      const params = (rawParams ?? {}) as TriggerLintParams;
      const res: TriggerLintResult = this.options.enableLint === false
        ? { scannedFiles: [], durationMs: 0 }
        : await this.runFrontendLint(params);
      const summary = this.store.summarize();
      if (params.caller !== 'desktop') {
        if (params.sessionId && res.scannedFiles.length > 0 && this.market.gitSafetyEnabled()) {
          const sessionId = params.sessionId;
          const caller = params.caller ?? 'hook-cli';
          await this.market.runGitSafety('acquire_file_locks', caller, (git, ctx) =>
            git.acquireFileLocks(this.lockWorkspace(ctx.cachePath), { sessionId, caller, files: res.scannedFiles }));
        }
        this.telemetry.record({
          caller: params.caller ?? 'hook-cli',
          tool: 'trigger_lint',
          files: res.scannedFiles,
          durationMs: res.durationMs,
          errorCount: summary.errorCount,
          warningCount: summary.warningCount,
        });
      }
      return res;
    };
    this.ipcServer.register('trigger_lint', triggerLint);

    for (const [operation, method] of Object.entries(feishuTaskMethods)) {
      this.ipcServer.register(method, async raw => {
        const { runFeishuTask, requireCleanFeishuCheck, FeishuTaskApi, feishuTaskFailure } = await import('../tools/feishu-tasks.js');
        const caller = (raw as { caller?: AgentCaller } | undefined)?.caller;
        let result: FeishuTaskResult | undefined;
        try {
          return await this.market.runtime.execute(FEISHU_PLUGIN_ID, method, caller ?? 'cli', async ctx => {
            const api = new FeishuTaskApi(await openWorkspaceFeishuTaskRequest(ctx));
            result = await runFeishuTask(operation as FeishuTaskOperation, raw, {
              projectRoot: this.workspace.paths.projectRoot, caller, openApi: async () => api, signal: ctx.signal,
              createSnapshot: (project, label) => this.market.runGitSafety('create_snapshot', caller ?? 'cli',
                (git, ctx) => git.createGitSafetySnapshot(project, label, ctx.signal)),
              requireCleanCheck: () => requireCleanFeishuCheck(
                () => triggerLint({ caller }),
                lintFailure => getDiagnostics({ fresh: true, freshTimeoutMs: 12_000, lintFailure, caller, maxItems: 10 }),
              ),
            });
            if (!result.ok && !['FEISHU_TASK_INVALID_INPUT', 'FEISHU_TASK_DIAGNOSTICS_FAILED',
              'FEISHU_TASK_COMPLETION_DISABLED'].includes(result.error.code)) {
              throw new PluginError('PLUGIN_CALL_FAILED', 'Feishu task operation failed.');
            }
            return result;
          });
        } catch (error) {
          if (result && error instanceof PluginError && error.code === 'PLUGIN_CALL_FAILED') return result;
          return feishuTaskFailure(error, error instanceof PluginError ? error.code : undefined);
        }
      });
    }

    this.ipcServer.register('get_project_context', (rawParams) => {
      const t0 = Date.now();
      const params = (rawParams ?? {}) as { caller?: AgentCaller };
      const ctx = inspectProjectContext(this.workspace.paths.projectRoot);
      ctx.compactText += '\n' + sourceCatalog(this.workspace);
      if (params.caller !== 'desktop') {
        const summary = this.store.summarize();
        this.telemetry.record({
          caller: params.caller ?? 'unknown',
          tool: 'get_project_context',
          durationMs: Date.now() - t0,
          errorCount: summary.errorCount,
          warningCount: summary.warningCount,
          compactTextLength: ctx.compactText.length,
          note: ctx.frameworks.join(' + '),
        });
      }
      return ctx;
    });

    this.ipcServer.register('get_file_impact', (rawParams) => {
      const t0 = Date.now();
      const params = (rawParams ?? {}) as { file?: string; caller?: AgentCaller };
      if (!params.file) throw new Error('Missing required param: file');
      const res = analyzeFileImpact(this.workspace.paths.projectRoot, params.file);
      if (params.caller !== 'desktop') {
        const summary = this.store.summarize();
        this.telemetry.record({
          caller: params.caller ?? 'hook-cli',
          tool: 'get_file_impact',
          files: [res.targetFile],
          durationMs: Date.now() - t0,
          errorCount: summary.errorCount,
          warningCount: summary.warningCount,
          compactTextLength: res.compactText.length,
          note: `${res.importers.length} importers`,
        });
      }
      return res;
    });

    this.ipcServer.register('check_ipc_bridge', (rawParams) => {
      const t0 = Date.now();
      const params = (rawParams ?? {}) as { caller?: AgentCaller };
      const res = checkIpcBridge(this.workspace.paths.projectRoot);
      if (params.caller !== 'desktop') {
        this.telemetry.record({
          caller: params.caller ?? 'hook-cli',
          tool: 'check_ipc_bridge',
          durationMs: Date.now() - t0,
          errorCount: res.missingInBackend.length,
          warningCount: res.unusedInFrontend.length,
          compactTextLength: res.compactText.length,
          note: `${res.matchedCount} aligned`,
        });
      }
      return res;
    });

    this.ipcServer.register('create_snapshot', async (rawParams) => {
      const t0 = Date.now();
      const params = (rawParams ?? {}) as { label?: string; caller?: AgentCaller };
      const res = await this.market.runGitSafety('create_snapshot', params.caller ?? 'cli',
        (git, ctx) => git.createGitSafetySnapshot(this.workspace.paths.projectRoot, params.label, ctx.signal));
      if (params.caller !== 'desktop') {
        const summary = this.store.summarize();
        this.telemetry.record({
          caller: params.caller ?? 'hook-cli',
          tool: 'create_snapshot',
          durationMs: Date.now() - t0,
          errorCount: summary.errorCount,
          warningCount: summary.warningCount,
          compactTextLength: res.compactText.length,
          note: `${res.label} (${res.sha})`,
        });
      }
      return res;
    });

    this.ipcServer.register('list_tasks', (rawParams) => {
      const t0 = Date.now();
      const params = (rawParams ?? {}) as { caller?: AgentCaller };
      const items = listTaskPackets(this.workspace);
      if (params.caller && params.caller !== 'desktop') {
        const summary = this.store.summarize();
        this.telemetry.record({
          caller: params.caller,
          tool: 'list_tasks',
          durationMs: Date.now() - t0,
          errorCount: summary.errorCount,
          warningCount: summary.warningCount,
          note: `${items.length} tasks`,
        });
      }
      return items;
    });

    this.ipcServer.register('get_task_packet', async (rawParams) => {
      const params = (rawParams ?? {}) as { taskId?: string; version?: number; caller?: AgentCaller };
      if (!params.taskId) throw new Error('Missing required param: taskId');
      if (params.caller !== 'desktop') return readLive({ query: params.taskId, taskLookup: true, caller: params.caller });
      const packet = getTaskPacket(this.workspace, params.taskId, params.version);
      if (!packet) throw new Error(`Task packet not found: ${params.taskId}`);
      return packet;
    });

    this.ipcServer.register('manage_task_version', (rawParams) => {
      const params = (rawParams ?? {}) as {
        taskId: string;
        action: 'pin' | 'unpin' | 'delete' | 'prune';
        version?: number;
        maxVersions?: number;
      };
      if (!params.taskId || !params.action) {
        throw new Error('Missing taskId or action');
      }
      return manageTaskVersion(this.workspace, params);
    });

    this.ipcServer.register('list_sources', (rawParams) => {
      const params = (rawParams ?? {}) as { caller?: AgentCaller };
      const sources = listConfiguredSources(this.workspace);
      const compactText = formatSourcesCompact(sources);
      if (params.caller && params.caller !== 'desktop') {
        const summary = this.store.summarize();
        this.telemetry.record({
          caller: params.caller,
          tool: 'list_sources',
          durationMs: 1,
          errorCount: summary.errorCount,
          warningCount: summary.warningCount,
          compactTextLength: compactText.length,
          note: `${sources.length} sources`,
        });
      }
      return { sources, compactText };
    });

    this.ipcServer.register('save_source', (rawParams) => {
      const source = rawParams as ConfiguredDataSource;
      return saveConfiguredSource(this.workspace, source);
    });

    this.ipcServer.register('delete_source', (rawParams) => {
      const params = (rawParams ?? {}) as { alias: string };
      return deleteConfiguredSource(this.workspace, params.alias);
    });

    this.ipcServer.register('document_login', async raw => {
      const { alias, action } = raw as { alias: string; action: LoginAction };
      return manageDocumentLogin(this.workspace, alias, action);
    });
    this.ipcServer.register('lanhu_catalog', async raw => {
      const params = raw as { alias: string; action: 'get' | 'sync' | 'select' | 'pull' | 'refresh' | 'enqueue' | 'enqueue-refresh' | 'retry-failed' | 'cancel' | 'page'; selectedUrls?: string[]; pageUrl?: string };
      return manageLanhuCatalog(this.workspace, params, this.market);
    });

    const readLive = async (params: { query: string; question?: string; caller?: AgentCaller; feishuOnly?: boolean; taskLookup?: boolean; refresh?: boolean }) => {
      const start = Date.now();
      const result = await pullConfiguredSource(this.workspace, params.query, params.question, { feishuOnly: params.feishuOnly, taskLookup: params.taskLookup }, params.refresh === true, this.market);
      const summary = this.store.summarize();
      this.telemetry.record({ caller: params.caller ?? 'unknown', tool: 'pull_source', durationMs: Date.now() - start,
        errorCount: summary.errorCount, warningCount: summary.warningCount, note: result.source.alias,
        compactTextLength: result.compactText.length });
      return { ...result, sourcePlugin: result.source.pluginId };
    };
    this.ipcServer.register('read_live_source', raw => readLive(raw as Parameters<typeof readLive>[0]));
    this.ipcServer.register('read_lanhu_snapshot', raw => readLive(raw as Parameters<typeof readLive>[0]));
    this.ipcServer.register('source_prompt_context', async raw => {
      const { prompt, sessionId, caller } = raw as { prompt: string; sessionId?: string; caller?: AgentCaller };
      const key = sessionId && sessionId.length <= 200 ? JSON.stringify([caller, sessionId]) : undefined;
      const sources = listConfiguredSources(this.workspace);
      const previous = key ? this.promptSources.get(key) : undefined;
      if (key) this.promptSources.delete(key);
      const match = promptSource(sources, prompt, previous);
      if (!match) return { compactText: '' };
      if (key) {
        if (this.promptSources.size >= 256) this.promptSources.delete(this.promptSources.keys().next().value!);
        this.promptSources.set(key, match.alias);
      }
      return readLive({ query: match.alias, question: prompt, caller });
    });

    this.ipcServer.register('pull_source', async (rawParams) => {
      const params = (rawParams ?? {}) as { query?: string; question?: string; caller?: AgentCaller; refresh?: boolean };
      if (!params.query) throw new Error('Missing required param: query (source alias or keyword)');
      if (params.caller !== 'desktop') return readLive({ ...params, query: params.query });
      const res = await pullConfiguredSource(this.workspace, params.query, params.question, undefined, params.refresh === true, this.market);
      return res;
    });

    this.ipcServer.register('report_back_source', async (rawParams) => {
      const t0 = Date.now();
      const params = reportBackParams.parse(rawParams);
      const { caller } = rawParams as { caller?: AgentCaller };
      const res = await reportBackConfiguredSource(this.workspace, params, this.market.runtime);
      if (caller !== 'desktop') {
        const summary = this.store.summarize();
        this.telemetry.record({
          caller: caller ?? 'hook-cli',
          tool: 'report_back_source',
          durationMs: Date.now() - t0,
          errorCount: summary.errorCount,
          warningCount: summary.warningCount,
          compactTextLength: res.compactText.length,
          note: `${res.source.alias} · ${params.records ? params.records.length + ' 条记录' : params.recordId + ' -> ' + (params.status ?? 'updated')}`,
        });
      }
      return res;
    });

    this.ipcServer.register('list_todos', (rawParams) => {
      const params = (rawParams ?? {}) as { status?: TodoStatus | 'all'; caller?: AgentCaller };
      const todos = listWorkspaceTodos(this.workspace, params.status ?? 'all');
      const compactText = formatTodosCompact(todos);
      if (params.caller && params.caller !== 'desktop') {
        const summary = this.store.summarize();
        this.telemetry.record({
          caller: params.caller,
          tool: 'list_todos',
          durationMs: 1,
          errorCount: summary.errorCount,
          warningCount: summary.warningCount,
          compactTextLength: compactText.length,
          note: `${todos.filter((t) => t.status !== 'done').length} pending`,
        });
      }
      return { todos, compactText, todoProjectHash: resolveTodoWorkspace(this.workspace).paths.projectHash };
    });

    for (const method of ['add_todo', 'add_todo_once'] as const) {
      this.ipcServer.register(method, (rawParams) => {
        const params = (rawParams ?? {}) as Parameters<typeof addWorkspaceTodo>[1];
        if (!params.title?.trim()) throw new Error('Missing todo title');
        if (method === 'add_todo_once' && !params.creationKey) throw new Error('Missing todo submission key');
        return addWorkspaceTodo(this.workspace, params);
      });
    }

    this.ipcServer.register('update_todo', (rawParams) => {
      const params = (rawParams ?? {}) as {
        id?: string;
        title?: string;
        note?: string;
        contentHtml?: string;
        attachments?: TodoAttachmentInput[];
        keepAttachmentIds?: string[];
        expectedRevision?: number;
        priority?: TodoPriority;
        status?: TodoStatus;
        caller?: AgentCaller;
      };
      if (!params.id) throw new Error('Missing todo id');
      const updated = editWorkspaceTodo(this.workspace, {
        id: params.id,
        title: params.title,
        note: params.note,
        contentHtml: params.contentHtml,
        attachments: params.attachments,
        keepAttachmentIds: params.keepAttachmentIds,
        expectedRevision: params.expectedRevision,
        priority: params.priority,
        status: params.status,
      });
      if (params.caller && params.caller !== 'desktop') {
        const summary = this.store.summarize();
        this.telemetry.record({
          caller: params.caller,
          tool: 'update_todo',
          durationMs: 1,
          errorCount: summary.errorCount,
          warningCount: summary.warningCount,
          note: `${updated.id} (${updated.status})`,
        });
      }
      return updated;
    });

    this.ipcServer.register('update_todo_status', (rawParams) => {
      const params = (rawParams ?? {}) as { id?: string; status?: TodoStatus; caller?: AgentCaller };
      if (!params.id || !params.status) throw new Error('Missing id or status');
      const updated = updateWorkspaceTodoStatus(this.workspace, params.id, params.status);
      if (params.caller && params.caller !== 'desktop') {
        const summary = this.store.summarize();
        this.telemetry.record({
          caller: params.caller,
          tool: 'update_todo_status',
          durationMs: 1,
          errorCount: summary.errorCount,
          warningCount: summary.warningCount,
          note: `${updated.id} -> ${updated.status}`,
        });
      }
      return updated;
    });

    this.ipcServer.register('get_repo_map', (rawParams) => {
      const t0 = Date.now();
      const params = (rawParams ?? {}) as {
        focus?: string[];
        tokenBudget?: number;
        maxDepth?: number;
        caller?: AgentCaller;
      };
      const res = generateRepoMap(this.options.projectRoot, {
        focus: params.focus,
        tokenBudget: params.tokenBudget,
        maxDepth: params.maxDepth,
      });
      if (params.caller && params.caller !== 'desktop') {
        const summary = this.store.summarize();
        this.telemetry.record({
          caller: params.caller,
          tool: 'get_repo_map',
          durationMs: Date.now() - t0,
          errorCount: summary.errorCount,
          warningCount: summary.warningCount,
          compactTextLength: res.compactText.length,
          note: `${res.shownFiles}/${res.totalFiles} files`,
        });
      }
      return res;
    });

    this.ipcServer.register('read_code_skeleton', (rawParams) => {
      const t0 = Date.now();
      const params = (rawParams ?? {}) as { file?: string; caller?: AgentCaller };
      if (!params.file) throw new Error('Missing file parameter');
      const res = readCodeSkeleton(this.options.projectRoot, params.file);
      if (params.caller && params.caller !== 'desktop') {
        const summary = this.store.summarize();
        this.telemetry.record({
          caller: params.caller,
          tool: 'read_code_skeleton',
          durationMs: Date.now() - t0,
          errorCount: summary.errorCount,
          warningCount: summary.warningCount,
          compactTextLength: res.compactText.length,
          note: `-${res.reductionPercent}% lines`,
        });
      }
      return res;
    });

    this.ipcServer.register('list_file_locks', async () => {
      return this.market.runGitSafety('list_file_locks', 'ipc', (git, ctx) => {
        const locks = git.listActiveFileLocks(this.lockWorkspace(ctx.cachePath));
        return { locks, compactText: git.formatLocksCompact(locks) };
      });
    });

    this.ipcServer.register('check_file_locks', async (rawParams) => {
      const params = (rawParams ?? {}) as { sessionId?: string; files?: string[] };
      const res = await this.market.runGitSafety('check_file_locks', 'ipc', (git, ctx) =>
        git.checkFileLockConflicts(this.lockWorkspace(ctx.cachePath), {
          sessionId: params.sessionId || 'unknown',
          files: params.files ?? [],
        }));
      if (!res.ok) {
        const lines = res.conflicts.map(
          (c) =>
            `[Quiteer Loom File Lock] BLOCKED: ${c.file} is currently being edited by ${c.ownerCaller}:${c.ownerSessionId} (${Math.ceil(c.remainingSeconds / 60)}m left). Do NOT overwrite — ask the user or wait.`,
        );
        return { ...res, compactText: lines.join('\n') };
      }
      return { ...res, compactText: 'OK' };
    });

    this.ipcServer.register('acquire_file_locks', async (rawParams) => {
      const params = (rawParams ?? {}) as {
        sessionId?: string;
        caller?: AgentCaller;
        files?: string[];
        taskHint?: string;
        ttlMs?: number;
      };
      const sessionId = params.sessionId || params.caller || 'default-session';
      const res = await this.market.runGitSafety('acquire_file_locks', 'ipc', (git, ctx) =>
        git.acquireFileLocks(this.lockWorkspace(ctx.cachePath), {
          sessionId,
          caller: params.caller || 'unknown',
          files: params.files ?? [],
          taskHint: params.taskHint,
          ttlMs: params.ttlMs,
        }));
      if (!res.ok) {
        const lines = res.conflicts.map(
          (c) =>
            `[Quiteer Loom File Lock] BLOCKED: ${c.file} is currently being edited by ${c.ownerCaller}:${c.ownerSessionId} (${Math.ceil(c.remainingSeconds / 60)}m left). Do NOT overwrite — ask the user or wait.`,
        );
        const summary = this.store.summarize();
        this.telemetry.record({
          caller: params.caller ?? 'hook-cli',
          tool: 'file_lock_blocked',
          files: res.conflicts.map((c) => c.file),
          durationMs: 1,
          errorCount: summary.errorCount,
          warningCount: summary.warningCount,
          note: `blocked by ${res.conflicts[0]?.ownerSessionId ?? 'other'}`,
        });
        return { ...res, compactText: lines.join('\n') };
      }
      return { ...res, compactText: 'OK' };
    });

    this.ipcServer.register('release_file_locks', async (rawParams) => {
      const params = (rawParams ?? {}) as { file?: string; sessionId?: string; all?: boolean };
      return this.market.runGitSafety('release_file_locks', 'ipc', (git, ctx) => {
        const locks = git.releaseFileLocks(this.lockWorkspace(ctx.cachePath), params);
        return { locks, compactText: git.formatLocksCompact(locks) };
      });
    });

    this.ipcServer.register('scan_branch_overlaps', async () => {
      return this.market.runGitSafety('scan_branch_overlaps', 'ipc', (git, ctx) =>
        git.scanBranchFileOverlaps(this.workspace.paths.projectRoot, parsePorcelainV1Z, ctx.signal));
    });

    this.ipcServer.register('generate_release_notes', (rawParams) => {
      const params = (rawParams ?? {}) as { baseRef?: string; caller?: AgentCaller };
      const res = generateReleaseNotes(this.options.projectRoot, this.workspace, params.baseRef);
      if (params.caller && params.caller !== 'desktop') {
        const summary = this.store.summarize();
        this.telemetry.record({
          caller: params.caller,
          tool: 'generate_release_notes',
          durationMs: 5,
          errorCount: summary.errorCount,
          warningCount: summary.warningCount,
          compactTextLength: res.markdown.length,
          note: `${res.changedFiles.length} files`,
        });
      }
      return res;
    });

    this.ipcServer.register('delete_todo', (rawParams) => {
      const params = (rawParams ?? {}) as { id?: string };
      if (!params.id) throw new Error('Missing id');
      return deleteWorkspaceTodo(this.workspace, params.id);
    });

    this.ipcServer.register('get_telemetry', async () => {
      const frontend = this.frontendDiagnostics;
      const freshness = await frontend?.getFreshness(undefined, 0);
      const { typecheck, lint } = this.diagnosticStates();
      const complete = frontend != null && frontend === this.frontendDiagnostics &&
        freshness?.status === 'complete' && typecheck.hasVerifiedResult === true &&
        (typecheck.status === 'ready' || typecheck.status === 'fallback') &&
        (lint.status === 'disabled' || (lint.status === 'ready' && !frontend.getLintFailure()));
      return this.telemetry.getSnapshot(this.store.summarize().errorCount, complete);
    });

    this.ipcServer.register('shutdown', async () => {
      setImmediate(() => {
        void this.stop();
      });
      return { stopping: true };
    });
  }

  /**
   * 统一文件与配置热监听：
   * - 业务代码变动（.ts/.js/.vue）-> 触发快通道增量 oxlint（TS 由常驻 --watch 自动感知）
   * - 宿主配置变动（eslint/tsconfig/package.json）-> 防抖热重载影子配置并同步重启对应引擎，上报驾驶舱
   */
  private handleFileEvent(filePath: string): void {
    const baseName = path.basename(filePath);
    const isRootConfig = path.dirname(path.resolve(filePath)) === this.workspace.paths.projectRoot;

    if (/^tsconfig.*\.json$/i.test(baseName) && this.frontendDiagnostics) {
      void this.reloadShadowConfigs(baseName);
      return;
    }
    if (isRootConfig && isFrontendConfig(baseName) && this.frontendDiagnostics) {
      this.scheduleConfigReload(baseName);
      return;
    }

    this.frontendDiagnostics?.handleFileChange(filePath);
  }

  private scheduleConfigReload(changedConfig: string): void {
    if (this.configReloadTimer) {
      clearTimeout(this.configReloadTimer);
    }
    this.configReloadTimer = setTimeout(() => {
      this.configReloadTimer = null;
      void this.reloadShadowConfigs(changedConfig);
    }, 250);
  }

  private async reloadShadowConfigs(changedConfig: string): Promise<void> {
    const t0 = Date.now();
    const actions = await this.queueFrontend(async () =>
      this.running ? await this.frontendDiagnostics?.reloadConfig(changedConfig) ?? [] : [],
    );

    if (changedConfig === 'package.json') {
      actions.push('project context refreshed');
    }

    const summary = this.store.summarize();
    this.telemetry.record({
      caller: 'desktop',
      tool: 'config_hot_reload',
      files: [changedConfig],
      durationMs: Date.now() - t0,
      errorCount: summary.errorCount,
      warningCount: summary.warningCount,
      note: actions.join(' · ') || 'config updated',
    });
  }

  private handleRemovedFile(file: string): void {
    this.frontendDiagnostics?.removeFile(file);
    this.store.removeFile(file);
    this.handleFileEvent(file);
  }

  private async syncFrontendWatcher(): Promise<void> {
    if (this.running && this.frontendDiagnostics && this.options.enableWatcher !== false) {
      if (!this.watcherClose) await this.startFileWatcher();
    } else if (this.watcherClose) {
      const close = this.watcherClose;
      this.watcherClose = null;
      await close();
    }
  }

  private async startFileWatcher(): Promise<void> {
    const projectRoot = this.workspace.paths.projectRoot;
    const isIgnoredWatchPath = createWatchFilter(projectRoot);
    try {
      const chokidar = await import('chokidar');
      const watcher = chokidar.watch(projectRoot, {
        ignoreInitial: true,
        followSymlinks: false,
        ignored: (targetPath: string) => isIgnoredWatchPath(path.relative(projectRoot, targetPath)),
      });
      watcher.on('add', (p: string) => this.handleFileEvent(p));
      watcher.on('change', (p: string) => this.handleFileEvent(p));
      watcher.on('unlink', (p: string) => this.handleRemovedFile(p));
      this.watcherClose = async () => {
        await watcher.close();
      };
      return;
    } catch {
      // fallback to native fs.watch
    }

    try {
      const nativeWatcher = fs.watch(projectRoot, { recursive: true }, (_event, filename) => {
        if (!filename || isIgnoredWatchPath(filename)) return;
        const full = path.join(projectRoot, filename);
        if (!fs.existsSync(full)) {
          this.handleRemovedFile(full);
        } else {
          this.handleFileEvent(full);
        }
      });
      this.watcherClose = async () => {
        nativeWatcher.close();
      };
    } catch {
      this.watcherClose = null;
    }
  }
}

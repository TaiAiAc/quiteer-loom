import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { promisify } from 'node:util';
import type { DiagnosticSink } from './host.js';
import type { DiagnosticSeverity, UnifiedDiagnostic } from '@shadow/protocol';
import type { EngineState, TriggerLintResult } from '@shadow/protocol';
import type { DiagnosticsWorkspace } from './host.js';

const execFileAsync = promisify(execFile);

const LINTABLE_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.mts',
  '.cts',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.vue',
]);

interface RawOxlintLabel {
  span?: {
    line?: number;
    column?: number;
    offset?: number;
    length?: number;
  };
  line?: number;
  column?: number;
}

interface RawOxlintDiagnostic {
  filename?: string;
  file?: string;
  message?: string;
  code?: string;
  rule?: string;
  ruleId?: string;
  severity?: string | number;
  help?: string;
  line?: number;
  column?: number;
  labels?: RawOxlintLabel[];
}

interface RawOxlintOutput {
  diagnostics?: RawOxlintDiagnostic[];
}

function mapOxlintSeverity(raw?: string | number): DiagnosticSeverity {
  if (raw === 2 || raw === 'error' || raw === 'Error') return 'error';
  if (raw === 1 || raw === 'warning' || raw === 'Warning' || raw === 'warn') return 'warning';
  return 'info';
}

/**
 * 解析 `oxlint --format json` 的标准输出为统一诊断数组。
 * 兼容 oxlint 各版本字段形态（labels[].span.line / 顶层 line / code / ruleId）。
 */
export function parseOxlintJsonOutput(
  stdout: string,
  projectRoot: string,
  requireReport = false,
): UnifiedDiagnostic[] {
  let parsed: RawOxlintOutput | RawOxlintDiagnostic[] | null;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    if (requireReport) throw new Error('Invalid oxlint JSON report');
    return [];
  }
  const rawList = Array.isArray(parsed) ? parsed : parsed?.diagnostics;
  if (!Array.isArray(rawList)) {
    if (requireReport) throw new Error('Invalid oxlint report: missing diagnostics array');
    return [];
  }
  const results: UnifiedDiagnostic[] = [];

  for (const item of rawList) {
    const rawFile = item.filename ?? item.file;
    if (!rawFile) {
      if (requireReport) throw new Error(item.message ?? 'oxlint reported an error without a file path');
      continue;
    }

    const absFile = path.isAbsolute(rawFile) ? rawFile : path.resolve(projectRoot, rawFile);
    const relFile = path.relative(projectRoot, absFile).split(path.sep).join('/');

    const firstLabel = item.labels?.[0];
    const line = firstLabel?.span?.line ?? firstLabel?.line ?? item.line ?? 1;
    const column = firstLabel?.span?.column ?? firstLabel?.column ?? item.column ?? 1;
    const code = item.code ?? item.ruleId ?? item.rule ?? 'oxlint';
    const message = (item.message ?? 'Lint diagnostic').replace(/\s+/g, ' ').trim();

    results.push({
      file: relFile,
      line: Math.max(1, line),
      column: Math.max(1, column),
      code,
      message,
      severity: mapOxlintSeverity(item.severity),
      source: 'oxlint',
      help: item.help,
    });
  }

  return results;
}

export interface OxlintEngineOptions {
  /** oxlint 可执行文件路径（默认自动解析本地 node_modules/.bin/oxlint 或全局 oxlint） */
  binaryPath?: string;
  /** 防抖窗口（ms），默认 60ms，保证高频改代码下 <100ms 响应 */
  debounceMs?: number;
  run?: typeof runOxlintAllowingLintErrors;
}

export class OxlintEngine {
  private readonly workspace: DiagnosticsWorkspace;
  private readonly store: DiagnosticSink;
  private readonly binaryPath?: string;
  private readonly debounceMs: number;
  private readonly run: typeof runOxlintAllowingLintErrors;

  private epoch = 0;
  private fullEpoch = 0;
  private latestFullStarted = 0;
  private readonly files = new Map<string, { epoch: number; pending: boolean; failure?: string }>();
  private fullFailure?: { epoch: number; detail: string };
  private readonly scans = new Map<number, AbortController>();

  private pendingFiles = new Set<string>();
  private debounceTimer: NodeJS.Timeout | null = null;
  private active = false;
  private state: EngineState = {
    name: 'oxlint',
    active: false,
    status: 'idle',
  };

  constructor(
    workspace: DiagnosticsWorkspace,
    store: DiagnosticSink,
    options: OxlintEngineOptions = {},
  ) {
    this.workspace = workspace;
    this.store = store;
    this.binaryPath = options.binaryPath;
    this.debounceMs = options.debounceMs ?? 60;
    this.run = options.run ?? runOxlintAllowingLintErrors;
  }

  public getState(): EngineState {
    if (!this.active) return { ...this.state };
    const failure = this.fullFailure?.detail ?? [...this.files.values()].find(file => file.failure)?.failure;
    if (failure) return { ...this.state, status: 'error', detail: failure };
    return { ...this.state, status: this.scans.size || this.pendingFiles.size ? 'running' : this.state.status };
  }

  private configPath?: string;

  public start(configPath?: string): void {
    this.configPath = configPath;
    this.active = true;
    this.state = {
      name: 'oxlint',
      active: true,
      status: 'running',
    };
  }

  public stop(): void {
    this.active = false;
    for (const controller of this.scans.values()) controller.abort();
    this.scans.clear();
    this.files.clear();
    this.fullEpoch = 0;
    this.latestFullStarted = 0;
    this.fullFailure = undefined;
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    this.pendingFiles.clear();
    this.state = {
      name: 'oxlint',
      active: false,
      status: 'idle',
    };
  }

  /**
   * 当文件变动监听器捕获保存事件时调用，合并防抖后触发增量扫描
   */
  public scheduleIncrementalLint(filePath: string): void {
    if (!this.active || !isLintableFile(filePath)) {
      return;
    }
    const file = this.store.normalizeFilePath(filePath);
    this.pendingFiles.add(file);
    this.files.set(file, { epoch: ++this.epoch, pending: true });

    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
    }
    this.debounceTimer = setTimeout(() => {
      const batch = Array.from(this.pendingFiles);
      this.pendingFiles.clear();
      this.debounceTimer = null;
      if (batch.length) void this.lintFiles(batch);
    }, this.debounceMs);
  }

  public invalidateRemovedFile(filePath: string): void {
    const file = this.store.normalizeFilePath(filePath);
    this.pendingFiles.delete(file);
    this.files.set(file, { epoch: ++this.epoch, pending: false });
    this.store.replaceFilesForSource('oxlint', [file], []);
  }

  /**
   * 立即执行全量或增量文件扫描，并将结果写入 DiagnosticSink
   */
  public async lintFiles(targetFiles?: string[]): Promise<TriggerLintResult> {
    const startMs = Date.now();
    const isFullScan = !targetFiles || targetFiles.length === 0;
    const normalizedTargets = isFullScan
      ? ['.']
      : targetFiles
          .map((f) => this.store.normalizeFilePath(f))
          .filter((f) => isLintableFile(f));

    if (!isFullScan && normalizedTargets.length === 0) {
      return { scannedFiles: [], durationMs: 0 };
    }

    if (!this.active) return { scannedFiles: [], durationMs: 0, lintFailure: 'Oxlint is stopped' };

    const epoch = ++this.epoch;
    const scan = new AbortController();
    this.scans.set(epoch, scan);
    if (isFullScan) this.latestFullStarted = epoch;
    for (const file of isFullScan ? [] : normalizedTargets) {
      this.pendingFiles.delete(file);
      this.files.set(file, { epoch, pending: true });
    }

    const args = ['--format', 'json'];
    if (this.configPath || fs.existsSync(this.workspace.paths.oxlintConfigPath)) {
      args.push('--config', this.configPath ?? this.workspace.paths.oxlintConfigPath);
    }
    args.push(...normalizedTargets);

    try {
      const resolved = this.binaryPath
        ? { cmd: this.binaryPath, prefixArgs: [] as string[] }
        : resolveOxlintInvocation(this.workspace.paths.projectRoot);
      const { stdout } = await this.run(
        resolved.cmd,
        [...resolved.prefixArgs, ...args],
        this.workspace.paths.projectRoot,
        scan.signal,
      );
      const diagnostics = parseOxlintJsonOutput(stdout, this.workspace.paths.projectRoot, true);

      if (scan.signal.aborted) throw new Error('Oxlint was stopped before the scan completed');
      if (epoch >= this.fullEpoch) {
        // Keep newer file decisions, including successful empty reports and deletions.
        if (isFullScan) {
          const preserve = new Set<string>();
          for (const [file, latest] of this.files) {
            if (latest.epoch > epoch) preserve.add(file);
            else this.files.delete(file);
          }
          this.store.replaceSourceDiagnostics('oxlint', diagnostics, preserve);
          this.fullEpoch = epoch;
          if (!this.fullFailure || this.fullFailure.epoch <= epoch) this.fullFailure = undefined;
        } else {
          const current = normalizedTargets.filter(file => this.files.get(file)?.epoch === epoch);
          const currentFiles = new Set(current);
          this.store.replaceFilesForSource('oxlint', current,
            diagnostics.filter(diagnostic => currentFiles.has(this.store.normalizeFilePath(diagnostic.file))));
          for (const file of current) this.files.set(file, { epoch, pending: false });
        }
      }

      this.state = { name: 'oxlint', active: true, status: 'ready', lastUpdatedAt: new Date().toISOString() };
      const incomplete = this.getFreshFailure(targetFiles);
      return incomplete ? { scannedFiles: [], durationMs: Date.now() - startMs, lintFailure: incomplete }
        : { scannedFiles: normalizedTargets, durationMs: Date.now() - startMs };
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      if (!scan.signal.aborted && epoch >= this.fullEpoch) {
        if (isFullScan && (!this.fullFailure || this.fullFailure.epoch <= epoch)) {
          this.fullFailure = { epoch, detail };
        } else if (!isFullScan) {
          for (const file of normalizedTargets) {
            if (this.files.get(file)?.epoch === epoch) this.files.set(file, { epoch, pending: false, failure: detail });
          }
        }
      }
      return { scannedFiles: [], durationMs: Date.now() - startMs, lintFailure: detail };
    } finally {
      this.scans.delete(epoch);
    }
  }

  getFreshFailure(targetFiles?: string[]): string | undefined {
    if (!this.active) return 'Oxlint is stopped';
    if (!targetFiles?.length) {
      if (this.fullFailure) return this.fullFailure.detail;
      if (!this.fullEpoch || this.latestFullStarted > this.fullEpoch) return 'Oxlint has no current full scan';
      for (const file of this.files.values()) {
        if (file.failure || file.pending) return file.failure ?? 'A newer Oxlint scan is still running';
      }
      return;
    }
    for (const target of targetFiles.filter(isLintableFile)) {
      const file = this.files.get(this.store.normalizeFilePath(target));
      if (file?.failure) return file.failure;
      if (file?.pending) return 'A newer Oxlint scan is still running';
      if (!file && this.fullFailure) return this.fullFailure.detail;
      if (!file && !this.fullEpoch) return 'Oxlint has no current scan for the requested files';
    }
  }
}

export function isLintableFile(filePath: string): boolean {
  return LINTABLE_EXTENSIONS.has(path.extname(filePath).toLowerCase());
}

function resolveOxlintInvocation(projectRoot: string): { cmd: string; prefixArgs: string[] } {
  const scriptCandidates = [
    path.join(projectRoot, 'node_modules', 'oxlint', 'bin', 'oxlint'),
    ...createRequire(new URL('../../../toolchain/package.json', import.meta.url)).resolve.paths('oxlint')!
      .map(modules => path.join(modules, 'oxlint', 'bin', 'oxlint')),
  ];
  for (const script of scriptCandidates) {
    if (fs.existsSync(script)) {
      return { cmd: process.execPath, prefixArgs: [script] };
    }
  }
  const ext = process.platform === 'win32' ? '.cmd' : '';
  return { cmd: `oxlint${ext}`, prefixArgs: [] };
}

/**
 * oxlint 在发现 lint 错误时通常以非 0 状态码退出，但 stdout 仍包含完整 JSON 诊断。
 * 因此需要捕获带 stdout 的 ExecFileException，将其视为正常分析结果。
 */
async function runOxlintAllowingLintErrors(
  binaryPath: string,
  args: string[],
  cwd: string,
  signal: AbortSignal,
): Promise<{ stdout: string; stderr: string }> {
  try {
    return await execFileAsync(binaryPath, args, {
      cwd,
      signal,
      shell: process.platform === 'win32' && /\.(cmd|bat)$/i.test(binaryPath),
      windowsHide: true,
      maxBuffer: 16 * 1024 * 1024,
      timeout: 30_000,
    });
  } catch (err: unknown) {
    const execErr = err as { code?: string | number; stdout?: string; stderr?: string };
    if (execErr.code === 1 && typeof execErr.stdout === 'string' && /^[{\[]/.test(execErr.stdout.trim())) {
      return { stdout: execErr.stdout, stderr: execErr.stderr ?? '' };
    }
    throw err;
  }
}

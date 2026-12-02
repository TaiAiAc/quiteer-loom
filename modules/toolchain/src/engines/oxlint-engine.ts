import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { DiagnosticsStore } from '../diagnostics/store.js';
import type { DiagnosticSeverity, UnifiedDiagnostic } from '@shadow/protocol';
import type { EngineState, TriggerLintResult } from '@shadow/protocol';
import type { ShadowWorkspace } from '../workspace/shadow-workspace.js';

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
}

export class OxlintEngine {
  private readonly workspace: ShadowWorkspace;
  private readonly store: DiagnosticsStore;
  private readonly binaryPath?: string;
  private readonly debounceMs: number;

  private pendingFiles = new Set<string>();
  private debounceTimer: NodeJS.Timeout | null = null;
  private active = false;
  private state: EngineState = {
    name: 'oxlint',
    active: false,
    status: 'idle',
  };

  constructor(
    workspace: ShadowWorkspace,
    store: DiagnosticsStore,
    options: OxlintEngineOptions = {},
  ) {
    this.workspace = workspace;
    this.store = store;
    this.binaryPath = options.binaryPath;
    this.debounceMs = options.debounceMs ?? 60;
  }

  public getState(): EngineState {
    return { ...this.state };
  }

  public start(): void {
    this.active = true;
    this.state = {
      name: 'oxlint',
      active: true,
      status: 'ready',
      lastUpdatedAt: new Date().toISOString(),
    };
  }

  public stop(): void {
    this.active = false;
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
    this.pendingFiles.add(this.workspace.toProjectRelativePath(filePath));

    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
    }
    this.debounceTimer = setTimeout(() => {
      const batch = Array.from(this.pendingFiles);
      this.pendingFiles.clear();
      this.debounceTimer = null;
      void this.lintFiles(batch);
    }, this.debounceMs);
  }

  /**
   * 立即执行全量或增量文件扫描，并将结果写入 DiagnosticsStore
   */
  public async lintFiles(targetFiles?: string[]): Promise<TriggerLintResult> {
    const startMs = Date.now();
    const isFullScan = !targetFiles || targetFiles.length === 0;
    const normalizedTargets = isFullScan
      ? ['.']
      : targetFiles
          .map((f) => this.workspace.toProjectRelativePath(f))
          .filter((f) => isLintableFile(f));

    if (!isFullScan && normalizedTargets.length === 0) {
      return { scannedFiles: [], durationMs: 0 };
    }

    this.state = {
      ...this.state,
      active: true,
      status: 'running',
    };

    const args = ['--format', 'json'];
    if (fs.existsSync(this.workspace.paths.oxlintConfigPath)) {
      args.push('--config', this.workspace.paths.oxlintConfigPath);
    }
    args.push(...normalizedTargets);

    try {
      const resolved = this.binaryPath
        ? { cmd: this.binaryPath, prefixArgs: [] as string[] }
        : resolveOxlintInvocation(this.workspace.paths.projectRoot);
      const { stdout } = await runOxlintAllowingLintErrors(
        resolved.cmd,
        [...resolved.prefixArgs, ...args],
        this.workspace.paths.projectRoot,
      );
      const diagnostics = parseOxlintJsonOutput(stdout, this.workspace.paths.projectRoot, true);

      if (isFullScan) {
        this.store.replaceSourceDiagnostics('oxlint', diagnostics);
      } else {
        this.store.replaceFilesForSource('oxlint', normalizedTargets, diagnostics);
      }

      this.state = {
        name: 'oxlint',
        active: true,
        status: 'ready',
        lastUpdatedAt: new Date().toISOString(),
      };
      return { scannedFiles: normalizedTargets, durationMs: Date.now() - startMs };
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      this.state = {
        name: 'oxlint',
        active: true,
        status: 'error',
        lastUpdatedAt: new Date().toISOString(),
        detail,
      };
      return { scannedFiles: [], durationMs: Date.now() - startMs, lintFailure: detail };
    }
  }
}

export function isLintableFile(filePath: string): boolean {
  return LINTABLE_EXTENSIONS.has(path.extname(filePath).toLowerCase());
}

function resolveOxlintInvocation(projectRoot: string): { cmd: string; prefixArgs: string[] } {
  const moduleDir = path.dirname(fileURLToPath(import.meta.url));
  const scriptCandidates = [
    path.join(projectRoot, 'node_modules', 'oxlint', 'bin', 'oxlint'),
    path.resolve(moduleDir, '../../node_modules/oxlint/bin/oxlint'),
    path.resolve(moduleDir, '../../../../node_modules/oxlint/bin/oxlint'),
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
): Promise<{ stdout: string; stderr: string }> {
  try {
    return await execFileAsync(binaryPath, args, {
      cwd,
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

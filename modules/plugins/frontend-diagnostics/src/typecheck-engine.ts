import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { PROJECT_DIAGNOSTIC_FILE } from '../../../toolchain/runtime/diagnostic-paths.mjs';
import type { DiagnosticSink } from './host.js';
import type { DiagnosticSeverity, DiagnosticSource, UnifiedDiagnostic } from '@shadow/protocol';
import type { EngineState, TypecheckFreshness } from '@shadow/protocol';
import type { DiagnosticsWorkspace } from './host.js';
import { projectInputs, createVueFallbackConfig, resolveSolutionTypecheckConfig } from './tsconfig-generator.js';
import { collectTypecheckFreshCutoffMs, safeMtimeMs, DEFAULT_FRESH_WAIT_TIMEOUT_MS, FRESH_FILE_CLOCK_MARGIN_MS, FreshCycleGate, TYPECHECK_FRESH_EXTS } from './fresh-cycle-gate.js';

/**
 * 匹配标准 tsc / tsgo / vue-tsc --pretty false 输出：
 * 1) 括号格式：src/App.vue(12,5): error TS2322: Type 'string' is not assignable to type 'number'.
 * 2) 冒号格式：src/App.vue:12:5 - error TS2322: Type 'string' is not assignable to type 'number'.
 */
const TSC_PAREN_RE = /^(.+?)\((\d+),(\d+)\):\s+(error|warning|message)\s+(TS\d+):\s+(.*)$/;
const TSC_COLON_RE = /^(.+?):(\d+):(\d+)\s+-\s+(error|warning|message)\s+(TS\d+):\s+(.*)$/;
const TSC_PROJECT_RE = /^(error|warning|message)\s+(TS\d+):\s+(.*)$/;
const WATCH_START_RE = /(?:Starting compilation in watch mode|File change detected\. Starting incremental compilation)/i;
const WATCH_DONE_RE = /Found\s+(\d+)\s+errors?\.\s+Watching for file changes/i;

/** 当 TS 7.1 contentMappers 无法加载或环境不兼容时触发自动降级到 vue-tsc 的错误码 */
const FALLBACK_TRIGGER_CODES = new Set(['TS18068', 'TS18075']);

export interface ParsedWatchBatch {
  diagnostics: UnifiedDiagnostic[];
  reportedErrorCount: number;
  requiresFallback: boolean;
  fallbackReason?: string;
  /** Wall-clock time when this watch cycle started (Date.now()). */
  cycleStartedAt: number | null;
  programFiles: Set<string>;
}

/**
 * 流式状态机：逐行解析 tsc / tsgo / vue-tsc --watch 的增量编译输出。
 * 每当一轮编译出现 `Found N errors. Watching for file changes.` 时触发 onBatchComplete。
 */
export class TscWatchStreamParser {
  private readonly projectRoot: string;
  private readonly source: DiagnosticSource;
  private buffer = '';
  private currentBatch: UnifiedDiagnostic[] = [];
  private lastDiag: UnifiedDiagnostic | null = null;
  private requiresFallback = false;
  private fallbackReason?: string;
  private currentCycleStartedAt: number | null = null;
  private programFiles = new Set<string>();

  constructor(projectRoot: string, source: DiagnosticSource) {
    this.projectRoot = path.resolve(projectRoot);
    this.source = source;
  }

  public get compiling(): boolean {
    return this.currentCycleStartedAt != null;
  }

  /**
   * 喂入一块原始 stdout/stderr 文本，返回本次触发完成的所有完整编译批次（通常 0 或 1 批）
   */
  public feed(chunk: string): ParsedWatchBatch[] {
    this.buffer += chunk;
    const completed: ParsedWatchBatch[] = [];

    let newlineIdx = this.buffer.indexOf('\n');
    while (newlineIdx !== -1) {
      const rawLine = this.buffer.slice(0, newlineIdx).replace(/\r$/, '');
      this.buffer = this.buffer.slice(newlineIdx + 1);
      const batch = this.processLine(rawLine);
      if (batch) {
        completed.push(batch);
      }
      newlineIdx = this.buffer.indexOf('\n');
    }

    return completed;
  }

  private processLine(line: string): ParsedWatchBatch | null {
    // 清除可能残余的 ANSI 控制符
    const clean = stripAnsi(line);

    if (WATCH_START_RE.test(clean)) {
      this.currentBatch = [];
      this.lastDiag = null;
      this.requiresFallback = false;
      this.fallbackReason = undefined;
      this.programFiles = new Set();
      this.currentCycleStartedAt = Date.now();
      return null;
    }

    const doneMatch = WATCH_DONE_RE.exec(clean);
    if (doneMatch) {
      const reportedErrorCount = Number.parseInt(doneMatch[1], 10);
      const batch: ParsedWatchBatch = {
        diagnostics: this.currentBatch,
        reportedErrorCount,
        requiresFallback: this.requiresFallback,
        fallbackReason: this.fallbackReason,
        cycleStartedAt: this.currentCycleStartedAt,
        programFiles: this.programFiles,
      };
      this.currentBatch = [];
      this.lastDiag = null;
      this.requiresFallback = false;
      this.fallbackReason = undefined;
      this.currentCycleStartedAt = null;
      this.programFiles = new Set();
      return batch;
    }

    const match = TSC_PAREN_RE.exec(clean) ?? TSC_COLON_RE.exec(clean);
    if (match) {
      const [, rawFile, lineStr, colStr, rawSev, code, message] = match;
      const absFile = path.isAbsolute(rawFile) ? rawFile : path.resolve(this.projectRoot, rawFile);
      const relFile = path.relative(this.projectRoot, absFile).split(path.sep).join('/');

      const severity: DiagnosticSeverity =
        rawSev === 'error' ? 'error' : rawSev === 'warning' ? 'warning' : 'info';

      const diag: UnifiedDiagnostic = {
        file: relFile,
        line: Number.parseInt(lineStr, 10),
        column: Number.parseInt(colStr, 10),
        code,
        message: message.trim(),
        severity,
        source: this.source,
      };

      if (FALLBACK_TRIGGER_CODES.has(code)) {
        this.requiresFallback = true;
        this.fallbackReason = `${code}: ${diag.message}`;
      }

      this.currentBatch.push(diag);
      this.lastDiag = diag;
      return null;
    }

    const projectMatch = TSC_PROJECT_RE.exec(clean);
    if (projectMatch) {
      const [, rawSev, code, message] = projectMatch;
      const severity: DiagnosticSeverity =
        rawSev === 'error' ? 'error' : rawSev === 'warning' ? 'warning' : 'info';

      const diag: UnifiedDiagnostic = {
        file: PROJECT_DIAGNOSTIC_FILE,
        line: 0,
        column: 0,
        code,
        message: message.trim(),
        severity,
        source: this.source,
      };

      if (FALLBACK_TRIGGER_CODES.has(code)) {
        this.requiresFallback = true;
        this.fallbackReason = `${code}: ${diag.message}`;
      }

      this.currentBatch.push(diag);
      this.lastDiag = diag;
      return null;
    }

    // --listFiles emits absolute paths from the actual program, including
    // files reached through imports (not just tsconfig's root names).
    if (this.currentCycleStartedAt != null && path.isAbsolute(clean) &&
        (TYPECHECK_FRESH_EXTS.has(path.extname(clean).toLowerCase()) || /\.json$/i.test(clean))) {
      this.programFiles.add(pathKey(clean));
      this.lastDiag = null;
      return null;
    }

    // 缩进续行（例如 TS 详细类型不匹配原因）：紧凑拼接到上一条诊断信息中
    if (this.lastDiag && /^\s+\S/.test(clean)) {
      const continuation = clean.trim();
      if (this.lastDiag.message.length < 240) {
        this.lastDiag.message = `${this.lastDiag.message} ${continuation}`;
      }
    }

    return null;
  }
}

function pathKey(file: string): string {
  const normalized = path.normalize(file);
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

function programPath(root: string, file: string): string {
  const absolute = path.resolve(root, file);
  // TS on Windows compares paths case-insensitively. Normalize symlinks as
  // well, since watch output and a Hook may address the same file differently.
  let canonical = absolute;
  try { canonical = fs.realpathSync.native(absolute); } catch { /* deleted file */ }
  return pathKey(canonical);
}

function stripAnsi(input: string): string {
  // eslint-disable-next-line no-control-regex
  return input.replace(/\u001b\[[0-9;]*[A-Za-z]/g, '');
}

export interface TypecheckEngineOptions {
  /** TS 7.1 Go 版可执行文件（默认探测本地 node_modules/.bin/tsc 或 tsgo） */
  ts7Binary?: string;
  /** 降级回退的 vue-tsc 可执行文件 */
  vueTscBinary?: string;
  /** 宿主原始 tsconfig 路径（降级到 vue-tsc 时使用） */
  fallbackTsconfigPath?: string | null;
  /** 是否允许在 TS 7.1 失败时自动降级到 vue-tsc --watch（默认 true） */
  allowFallback?: boolean;
  multiple?: boolean;
}

/**
 * 热通道类型检查引擎：
 * - 首选常驻 TS 7.1 (Go) + @vue/content-mapper (`--watch --noEmit --pretty false --runExternalCode`)
 * - 若 TS 7.1 不兼容或无法解析 @vue/content-mapper（TS18075/TS18068/进程异常），自动降级到 `vue-tsc --watch`
 */
export class TypecheckEngine {
  private readonly workspace: DiagnosticsWorkspace;
  private readonly store: Pick<DiagnosticSink, 'clearSource' | 'replaceSourceDiagnostics'>;
  private readonly options: TypecheckEngineOptions;

  private child: ChildProcess | null = null;
  private mode: DiagnosticSource = 'ts7';
  private stopped = false;
  private generatedInputs = new Map<string, number>();
  private lastBatch: ParsedWatchBatch | null = null;
  private checkingConfig: string | undefined;
  private failure: Extract<TypecheckFreshness, { detail: string }> | null = null;
  private readonly cycleGate: FreshCycleGate;
  private state: EngineState = {
    name: 'ts7',
    active: false,
    status: 'idle',
  };

  constructor(
    workspace: DiagnosticsWorkspace,
    store: Pick<DiagnosticSink, 'clearSource' | 'replaceSourceDiagnostics'>,
    options: TypecheckEngineOptions = {},
    cycleGate?: FreshCycleGate,
  ) {
    this.workspace = workspace;
    this.store = store;
    this.options = options;
    this.cycleGate = cycleGate ?? new FreshCycleGate();
  }

  public getState(): EngineState {
    return { ...this.state };
  }

  /**
   * Wait until a typecheck watch cycle that started at or after cutoffMs has completed.
   * Used by `shadow-check --fresh` so the result is bound to the save/overwrite round.
   */
  public waitForFreshCycle(cutoffMs: number, timeoutMs = DEFAULT_FRESH_WAIT_TIMEOUT_MS): Promise<boolean> {
    return this.cycleGate.waitForCutoff(cutoffMs, timeoutMs);
  }

  // Some compiler watchers list resolved JSON but do not schedule a cycle on save.
  hasDirtyJson(): boolean {
    const batch = this.lastBatch;
    if (batch?.cycleStartedAt == null) return false;
    for (const file of batch.programFiles) {
      if (!/\.json$/i.test(file)) continue;
      const stamp = safeMtimeMs(file);
      if (!stamp || stamp + FRESH_FILE_CLOCK_MARGIN_MS > batch.cycleStartedAt) return true;
    }
    return false;
  }

  public async getFreshness(files?: string[], timeoutMs = DEFAULT_FRESH_WAIT_TIMEOUT_MS): Promise<TypecheckFreshness> {
    const root = this.workspace.paths.projectRoot;
    const typedFiles = files?.filter(file => TYPECHECK_FRESH_EXTS.has(path.extname(file).toLowerCase()) ||
      (/\.json$/i.test(file) && !/^(?:tsconfig.*|package)\.json$/i.test(path.basename(file))));
    const configFiles = files?.filter((file) => /^(?:tsconfig.*|package)\.json$/i.test(path.basename(file)));
    const relevant = [...(typedFiles ?? []), ...(configFiles ?? [])];
    if (files?.length && relevant.length === 0) return { status: 'not_applicable' };
    if (this.failure) return this.failure;

    const targets = (typedFiles ?? []).map((file) => ({
      file, spelled: pathKey(path.resolve(root, file)), canonical: programPath(root, file),
    }));
    const missing = (): string[] => targets.filter(({ spelled, canonical }) =>
      !this.lastBatch?.programFiles.has(spelled) && !this.lastBatch?.programFiles.has(canonical),
    ).map(({ file }) => file);
    const notCovered = (uncovered: string[], diagnosticsCurrent: boolean): TypecheckFreshness => ({
      status: 'not_covered',
      ...(diagnosticsCurrent ? { diagnosticsCurrent: true } : {}),
      detail: uncovered.length ? 'Requested files were not in the last completed TypeScript program'
        : 'The active TypeScript program did not list any source files',
      ...(uncovered.length ? { files: uncovered } : {}),
    });
    const cutoffFiles = relevant.length && this.checkingConfig
      ? [...relevant, this.checkingConfig] : relevant;
    // A save in one program won't trigger an unrelated watcher.
    let expected: string[] = [];
    const readCutoff = () => {
      let inputs = cutoffFiles;
      if (this.options.multiple && this.checkingConfig) {
        expected = projectInputs(this.checkingConfig);
        inputs = [this.checkingConfig, ...expected];
      }
      return collectTypecheckFreshCutoffMs(root, inputs, this.lastBatch?.programFiles, this.generatedInputs) + FRESH_FILE_CLOCK_MARGIN_MS;
    };
    // Re-evaluate inputs at completion: a dependency may be saved while waiting,
    // or a compiler-generated declaration may now belong to the completed batch.
    const bound = timeoutMs <= 0
      ? this.cycleGate.isBoundTo(readCutoff())
      : await this.cycleGate.waitForCutoff(readCutoff, timeoutMs);
    if (this.failure) return this.failure;
    if (!this.lastBatch) {
      return { status: 'timeout', detail: 'Timed out waiting for a completed TypeScript watch cycle' };
    }
    if (this.lastBatch.cycleStartedAt == null) {
      return { status: 'unverified', detail: 'The TypeScript watch cycle had no observed start' };
    }
    if (this.lastBatch.reportedErrorCount > this.lastBatch.diagnostics.filter((d) => d.severity === 'error').length) {
      return { status: 'unverified', detail: 'The TypeScript watch cycle reported errors that were not parsed' };
    }
    const uncovered = missing();
    const current = bound && this.state.status !== 'running' && this.cycleGate.isBoundTo(readCutoff());
    if (!this.lastBatch.programFiles.size) return notCovered([], current);
    if (!files?.length && expected.length) {
      const program = this.lastBatch.programFiles;
      const absent = expected.filter(file => TYPECHECK_FRESH_EXTS.has(path.extname(file).toLowerCase()) &&
        !program.has(pathKey(file)) && !program.has(programPath(root, file)));
      if (absent.length) return notCovered(absent, false);
    }
    if (uncovered.length) return notCovered(uncovered, current);
    if (!current) {
      return { status: 'timeout', detail: 'Timed out waiting for a TypeScript watch cycle covering the save' };
    }
    return { status: 'complete' };
  }

  public start(): void {
    this.stopped = false;
    const config = this.options.fallbackTsconfigPath;
    const resolved = config && resolveSolutionTypecheckConfig(this.workspace.paths.projectRoot, config);
    if (this.options.allowFallback !== false && resolved) {
      const scope = resolved === config ? 'checking the solution root only' : 'checking the single referenced project';
      this.fallbackToVueTsc(scope, resolved);
    } else {
      this.spawnPrimaryTs7();
    }
  }

  public stop(): void {
    this.stopped = true;
    this.killChild();
    this.failure = { status: 'checker_unavailable', detail: 'The TypeScript checker stopped' };
    this.cycleGate.abort();
    this.state = {
      name: this.mode,
      active: false,
      status: 'idle',
    };
  }

  private spawnPrimaryTs7(): void {
    this.mode = 'ts7';
    this.checkingConfig = this.options.fallbackTsconfigPath ?? undefined;
    const bin = this.options.ts7Binary ?? resolveTs7Binary(this.workspace.paths.projectRoot);
    const args = [
      '--watch',
      '--noEmit',
      '--pretty',
      'false',
      '--preserveWatchOutput',
      '--listFiles',
      '--runExternalCode',
      '-p',
      this.workspace.paths.tsconfigShadowPath,
    ];

    this.state = {
      name: 'ts7',
      active: true,
      status: 'running',
      detail: `Starting ${bin} with tsconfig.shadow.json`,
    };

    this.attachWatchProcess(bin, args, 'ts7');
  }

  private fallbackToVueTsc(reason: string, selectedConfig?: string): void {
    if (this.stopped || this.mode === 'vue-tsc' || this.options.allowFallback === false) {
      return;
    }

    this.killChild();
    this.store.clearSource('ts7');
    this.mode = 'vue-tsc';

    const bin = this.options.vueTscBinary ?? resolveVueTscBinary(this.workspace.paths.projectRoot);
    const configPath =
      selectedConfig ?? this.options.fallbackTsconfigPath ?? this.workspace.paths.tsconfigShadowPath;
    this.checkingConfig = configPath;
    let shadowConfig = configPath;
    try {
      if (configPath !== this.workspace.paths.tsconfigShadowPath) {
        shadowConfig = createVueFallbackConfig(configPath, this.workspace.paths.configDir);
      }
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      this.failure = { status: 'checker_unavailable', detail };
      this.state = { name: 'vue-tsc', active: false, status: 'error', detail };
      this.cycleGate.abort();
      return;
    }
    const args = [
      '--watch',
      '--noEmit',
      '--pretty',
      'false',
      '--preserveWatchOutput',
      '--listFiles',
      '--incremental',
      '--tsBuildInfoFile',
      path.join(this.workspace.paths.configDir, 'vue-tsc.tsbuildinfo'),
      '-p',
      shadowConfig,
    ];

    this.state = {
      name: 'vue-tsc',
      active: true,
      status: 'running',
      lastUpdatedAt: new Date().toISOString(),
      detail: `Fallback from TS 7.1 (${reason})`,
    };

    this.attachWatchProcess(bin, args, 'vue-tsc');
  }

  private attachWatchProcess(bin: string, args: string[], source: DiagnosticSource): void {
    this.cycleGate.reset();
    this.lastBatch = null;
    this.failure = null;
    const parser = new TscWatchStreamParser(this.workspace.paths.projectRoot, source);

    // Spawn a supplied Node entry directly so stopping the watcher terminates the compiler itself.
    const isNodeEntry = /\.[cm]?js$/i.test(bin);
    const proc = spawn(isNodeEntry ? process.execPath : bin, isNodeEntry ? [bin, ...args] : args, {
      cwd: this.workspace.paths.projectRoot,
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: process.platform === 'win32' && /\.(cmd|bat)$/i.test(bin),
      windowsHide: true,
      env: { ...process.env, FORCE_COLOR: '0', NO_COLOR: '1' },
    });
    this.child = proc;

    const handleChunk = (buf: Buffer): void => {
      if (this.child !== proc) return;
      const batches = parser.feed(buf.toString('utf8'));
      for (const batch of batches) {
        if (source === 'ts7' && batch.requiresFallback && this.options.allowFallback !== false) {
          this.fallbackToVueTsc(batch.fallbackReason ?? 'content mapper unavailable');
          return;
        }

        this.store.replaceSourceDiagnostics(source, batch.diagnostics);
        this.lastBatch = batch;
        this.generatedInputs.clear();
        if (source === 'vue-tsc') {
          for (const file of batch.programFiles) {
            if (/[\\/]node_modules[\\/]\.vue-global-types[\\/]vue_[\d._-]+\.d\.ts$/i.test(file)) {
              this.generatedInputs.set(file, safeMtimeMs(file));
            }
          }
        }
        if (batch.cycleStartedAt != null) {
          // A chunk may contain several watch starts and completions.
          this.cycleGate.onWatchStart(batch.cycleStartedAt);
          this.cycleGate.onBatchComplete();
        }
        this.state = {
          name: source,
          active: true,
          status: source === 'vue-tsc' ? 'fallback' : 'ready',
          hasVerifiedResult: batch.cycleStartedAt != null && batch.programFiles.size > 0 &&
            batch.reportedErrorCount <= batch.diagnostics.filter(d => d.severity === 'error').length,
          lastUpdatedAt: new Date().toISOString(),
          detail: `${batch.diagnostics.length} diagnostics`,
        };
      }
      if (parser.compiling) this.state = { ...this.state, status: 'running', hasVerifiedResult: false };
    };

    proc.stdout?.on('data', handleChunk);
    proc.stderr?.on('data', (buf: Buffer) => {
      if (this.child !== proc) return;
      const text = buf.toString('utf8');
      // TS < 7.1 不认识 --runExternalCode 时直接触发降级
      if (source === 'ts7' && /Unknown compiler option.*runExternalCode/i.test(text)) {
        this.fallbackToVueTsc('installed tsc does not support --runExternalCode');
        return;
      }
      handleChunk(buf);
    });

    const fail = (status: 'checker_exited' | 'checker_unavailable', detail: string): void => {
      this.child = null;
      this.failure = { status, detail };
      this.state = { name: source, active: false, status: 'error', lastUpdatedAt: new Date().toISOString(), detail };
      this.cycleGate.abort();
    };

    proc.on('error', (err) => {
      if (this.child !== proc) return;
      if (source === 'ts7' && this.options.allowFallback !== false) {
        this.fallbackToVueTsc(`spawn error: ${err.message}`);
      } else {
        fail('checker_unavailable', err.message);
      }
    });

    proc.on('exit', (code, signal) => {
      if (this.child !== proc || this.stopped) return;
      const detail = `${source} watch exited ${signal ? `on ${signal}` : `with code ${code ?? 'unknown'}`}`;
      if (source === 'ts7' && this.options.allowFallback !== false) {
        this.fallbackToVueTsc(detail);
      } else {
        fail('checker_exited', detail);
      }
    });
  }

  private killChild(): void {
    if (this.child && !this.child.killed) {
      try {
        this.child.kill('SIGTERM');
      } catch {
        // ignore
      }
    }
    this.child = null;
  }
}

function resolveVueTscBinary(projectRoot: string): string {
  const nodeEntry = path.join(projectRoot, 'node_modules', 'vue-tsc', 'bin', 'vue-tsc.js');
  if (fs.existsSync(nodeEntry)) return nodeEntry;
  const binName = 'vue-tsc';
  const ext = process.platform === 'win32' ? '.cmd' : '';
  const localBin = path.join(projectRoot, 'node_modules', '.bin', `${binName}${ext}`);
  if (fs.existsSync(localBin)) {
    return localBin;
  }
  return `${binName}${ext}`;
}

function resolveTs7Binary(projectRoot: string): string {
  const ext = process.platform === 'win32' ? '.cmd' : '';
  for (const candidate of ['tsgo', 'tsc']) {
    const localBin = path.join(projectRoot, 'node_modules', '.bin', `${candidate}${ext}`);
    if (fs.existsSync(localBin)) {
      return localBin;
    }
  }
  return `tsc${ext}`;
}

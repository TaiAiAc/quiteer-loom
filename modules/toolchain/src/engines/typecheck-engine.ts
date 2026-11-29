import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { PROJECT_DIAGNOSTIC_FILE, type DiagnosticsStore } from '../diagnostics/store.js';
import type { DiagnosticSeverity, DiagnosticSource, UnifiedDiagnostic } from '@shadow/protocol';
import type { EngineState } from '@shadow/protocol';
import type { ShadowWorkspace } from '../workspace/shadow-workspace.js';
import { DEFAULT_FRESH_WAIT_TIMEOUT_MS, FreshCycleGate } from './fresh-cycle-gate.js';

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
  cycleStartedAt: number;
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

  constructor(projectRoot: string, source: DiagnosticSource) {
    this.projectRoot = path.resolve(projectRoot);
    this.source = source;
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
        cycleStartedAt: this.currentCycleStartedAt ?? Date.now(),
      };
      this.currentBatch = [];
      this.lastDiag = null;
      this.requiresFallback = false;
      this.fallbackReason = undefined;
      this.currentCycleStartedAt = null;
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
}

/**
 * 热通道类型检查引擎：
 * - 首选常驻 TS 7.1 (Go) + @vue/content-mapper (`--watch --noEmit --pretty false --runExternalCode`)
 * - 若 TS 7.1 不兼容或无法解析 @vue/content-mapper（TS18075/TS18068/进程异常），自动降级到 `vue-tsc --watch`
 */
export class TypecheckEngine {
  private readonly workspace: ShadowWorkspace;
  private readonly store: DiagnosticsStore;
  private readonly options: TypecheckEngineOptions;

  private child: ChildProcess | null = null;
  private mode: DiagnosticSource = 'ts7';
  private stopped = false;
  private readonly cycleGate: FreshCycleGate;
  private state: EngineState = {
    name: 'ts7',
    active: false,
    status: 'idle',
  };

  constructor(
    workspace: ShadowWorkspace,
    store: DiagnosticsStore,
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

  public start(): void {
    this.stopped = false;
    this.spawnPrimaryTs7();
  }

  public stop(): void {
    this.stopped = true;
    this.killChild();
    this.state = {
      name: this.mode,
      active: false,
      status: 'idle',
    };
  }

  private spawnPrimaryTs7(): void {
    this.mode = 'ts7';
    const bin = this.options.ts7Binary ?? resolveTs7Binary(this.workspace.paths.projectRoot);
    const args = [
      '--watch',
      '--noEmit',
      '--pretty',
      'false',
      '--preserveWatchOutput',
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

  private fallbackToVueTsc(reason: string): void {
    if (this.stopped || this.mode === 'vue-tsc' || this.options.allowFallback === false) {
      return;
    }

    this.killChild();
    this.store.clearSource('ts7');
    this.mode = 'vue-tsc';

    const bin = this.options.vueTscBinary ?? resolveLocalBinary(this.workspace.paths.projectRoot, 'vue-tsc');
    const configPath =
      this.options.fallbackTsconfigPath ?? this.workspace.paths.tsconfigShadowPath;
    const args = [
      '--watch',
      '--noEmit',
      '--pretty',
      'false',
      '--preserveWatchOutput',
      '-p',
      configPath,
    ];

    this.state = {
      name: 'vue-tsc',
      active: true,
      status: 'fallback',
      lastUpdatedAt: new Date().toISOString(),
      detail: `Fallback from TS 7.1 (${reason})`,
    };

    this.attachWatchProcess(bin, args, 'vue-tsc');
  }

  private attachWatchProcess(bin: string, args: string[], source: DiagnosticSource): void {
    this.cycleGate.reset();
    const parser = new TscWatchStreamParser(this.workspace.paths.projectRoot, source);

    const proc = spawn(bin, args, {
      cwd: this.workspace.paths.projectRoot,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, FORCE_COLOR: '0', NO_COLOR: '1' },
    });
    this.child = proc;

    const handleChunk = (buf: Buffer): void => {
      const batches = parser.feed(buf.toString('utf8'));
      for (const batch of batches) {
        if (source === 'ts7' && batch.requiresFallback && this.options.allowFallback !== false) {
          this.fallbackToVueTsc(batch.fallbackReason ?? 'content mapper unavailable');
          return;
        }

        this.cycleGate.onWatchStart(batch.cycleStartedAt);
        this.cycleGate.onBatchComplete(Date.now());
        this.store.replaceSourceDiagnostics(source, batch.diagnostics);
        this.state = {
          name: source,
          active: true,
          status: source === 'vue-tsc' ? 'fallback' : 'ready',
          lastUpdatedAt: new Date().toISOString(),
          detail: `${batch.diagnostics.length} diagnostics`,
        };
      }
    };

    proc.stdout?.on('data', handleChunk);
    proc.stderr?.on('data', (buf: Buffer) => {
      const text = buf.toString('utf8');
      // TS < 7.1 不认识 --runExternalCode 时直接触发降级
      if (source === 'ts7' && /Unknown compiler option.*runExternalCode/i.test(text)) {
        this.fallbackToVueTsc('installed tsc does not support --runExternalCode');
        return;
      }
      handleChunk(buf);
    });

    proc.on('error', (err) => {
      if (source === 'ts7' && this.options.allowFallback !== false) {
        this.fallbackToVueTsc(`spawn error: ${err.message}`);
      } else {
        this.state = {
          name: source,
          active: false,
          status: 'error',
          lastUpdatedAt: new Date().toISOString(),
          detail: err.message,
        };
      }
    });

    proc.on('exit', (code) => {
      if (this.stopped) return;
      if (source === 'ts7' && code !== 0 && this.options.allowFallback !== false) {
        this.fallbackToVueTsc(`exited with code ${code ?? 'unknown'}`);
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

function resolveLocalBinary(projectRoot: string, binName: string): string {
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

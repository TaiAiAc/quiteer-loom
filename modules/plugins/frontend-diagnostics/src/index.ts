import fs from 'node:fs';
import path from 'node:path';
import type { EngineState, PluginDoctorCheck, TriggerLintResult, TypecheckFreshness } from '@shadow/protocol';
import type { DiagnosticSink, DiagnosticsWorkspace } from './host.js';
import { ensureShadowOxlintConfig, hostOxlintRevision } from './oxlint-migrator.js';
import { DEFAULT_FRESH_WAIT_TIMEOUT_MS } from './fresh-cycle-gate.js';
import { OxlintEngine, isLintableFile } from './oxlint-engine.js';
import { TypecheckProjects } from './typecheck-projects.js';

export { isLintableFile };

export interface DiagnosticsOptions {
  enableLint: boolean;
  enableTypecheck: boolean;
  enableWatcher?: boolean;
  oxlintBinary?: string;
  ts7Binary?: string;
  vueTscBinary?: string;
}

export class FrontendDiagnostics {
  private readonly lint: OxlintEngine;
  private typecheck?: TypecheckProjects;
  private initialLint?: Promise<TriggerLintResult>;
  private oxlintRevision = '';
  private lintDependencies = new Set<string>();
  private lintConfigError?: string;
  private typecheckConfigError?: string;
  private stopped = false;
  private configWarnings: string[] = [];

  constructor(
    private readonly workspace: DiagnosticsWorkspace,
    private readonly store: DiagnosticSink,
    private readonly options: DiagnosticsOptions,
  ) {
    this.lint = new OxlintEngine(workspace, store, { binaryPath: options.oxlintBinary });
  }

  async start(): Promise<void> {
    if (this.options.enableLint) {
      await this.reloadLintConfig();
    }
    if (!this.stopped && this.options.enableTypecheck) this.restartTypecheck();
  }

  stop(): void {
    this.stopped = true;
    this.watchLintDependencies(new Set());
    this.initialLint = undefined;
    this.lint.stop();
    this.typecheck?.stop();
    for (const source of ['oxlint', 'ts7', 'vue-tsc'] as const) this.store.clearSource(source);
  }

  states(): { lint: EngineState; typecheck: EngineState } {
    return {
      lint: this.options.enableLint && !this.lintConfigError ? this.lint.getState()
        : { name: 'oxlint', active: false, status: this.lintConfigError ? 'error' : 'disabled', detail: this.lintConfigError },
      typecheck: this.typecheck?.getState() ??
        { name: 'ts7', active: false, status: this.typecheckConfigError ? 'error' : 'disabled', detail: this.typecheckConfigError },
    };
  }

  doctor(): PluginDoctorCheck[] {
    const { lint, typecheck } = this.states();
    return [lint, typecheck].map((engine, index) => ({
      key: index === 0 ? 'lint' : 'typecheck',
      label: engine.name,
      status: engine.status === 'error' ? 'fail'
        : (engine.status === 'ready' || engine.status === 'fallback') && (index === 0 || engine.hasVerifiedResult) ? 'pass' : 'warn',
      detail: [engine.detail ?? engine.status, ...(index === 0 ? this.configWarnings : [])].join(' · '),
    }));
  }

  lintFiles(files?: string[]): Promise<TriggerLintResult> {
    if (this.options.enableLint && !this.lintConfigError) return this.lint.lintFiles(files);
    return Promise.resolve({ scannedFiles: [], durationMs: 0, lintFailure: this.lintConfigError ?? 'Oxlint is disabled' });
  }

  async waitForInitialLint(timeout = DEFAULT_FRESH_WAIT_TIMEOUT_MS): Promise<number> {
    if (this.options.enableLint && this.oxlintRevision !== hostOxlintRevision(this.workspace.paths.projectRoot)) {
      await this.reloadLintConfig();
    }
    if (!this.initialLint || timeout <= 0) return timeout;
    const start = Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([this.initialLint, new Promise<void>(resolve => { timer = setTimeout(resolve, timeout); })]);
    } finally {
      clearTimeout(timer);
    }
    return Math.max(0, timeout - (Date.now() - start));
  }

  getLintFailure(files?: string[]): string | undefined {
    if (this.lintConfigError || !this.options.enableLint) return this.lintConfigError ?? 'Oxlint is disabled';
    if (this.oxlintRevision !== hostOxlintRevision(this.workspace.paths.projectRoot)) {
      return 'Oxlint configuration changed since the last scan';
    }
    return this.lint.getFreshFailure(files);
  }

  async getFreshness(files?: string[], timeout = DEFAULT_FRESH_WAIT_TIMEOUT_MS): Promise<TypecheckFreshness> {
    const deadline = Date.now() + timeout;
    // A read can beat chokidar, or an old set of watchers can finish during a reload.
    do {
      if (!this.stopped && this.typecheck?.inputsChanged()) this.restartTypecheck();
      const projects = this.typecheck;
      if (!projects || this.stopped) return {
        status: 'checker_unavailable',
        detail: this.typecheckConfigError ?? 'TypeScript checking is not enabled',
      };
      const result = await projects.getFreshness(files, Math.max(0, deadline - Date.now()));
      if (projects === this.typecheck && !projects.inputsChanged()) return result;
    } while (Date.now() < deadline);
    return { status: 'timeout', detail: 'TypeScript configuration changed while checking' };
  }

  handleFileChange(file: string): void {
    if (this.lintDependencies.has(path.resolve(file))) this.onLintDependencyChange();
    if (/\.json$/i.test(file) && this.typecheck?.inputsChanged()) this.restartTypecheck();
    if (!this.lintConfigError) this.lint.scheduleIncrementalLint(file);
  }

  removeFile(file: string): void {
    if (this.options.enableLint && isLintableFile(file)) this.lint.invalidateRemovedFile(file);
  }

  async reloadConfig(name: string): Promise<string[]> {
    const actions = [];
    if (this.options.enableLint && /^(?:\.oxlintrc\.jsonc?|\.eslintrc(?:\..*)?|eslint\.config\..+)$/.test(name)) {
      if (!name.startsWith('.oxlintrc.') || this.oxlintRevision !== hostOxlintRevision(this.workspace.paths.projectRoot)) {
        await this.reloadLintConfig();
      }
      actions.push(this.lintConfigError ?? 'oxlintrc reloaded');
    }
    if (!this.stopped && this.options.enableTypecheck && /^(?:tsconfig.*|package)\.json$/i.test(name)) {
      if (!this.typecheck || this.typecheck.inputsChanged()) this.restartTypecheck();
      actions.push(this.typecheckConfigError ?? 'tsconfig.shadow reloaded');
    }
    return actions;
  }

  private readonly onLintDependencyChange = () => {
    if (!this.stopped && this.oxlintRevision !== hostOxlintRevision(this.workspace.paths.projectRoot)) {
      void this.reloadLintConfig();
    }
  };

  private watchLintDependencies(next: Set<string>): void {
    // An explicit extends can also point outside the project or into an ignored directory.
    if (this.options.enableWatcher !== false) {
      for (const file of this.lintDependencies) {
        if (!next.has(file)) fs.unwatchFile(file, this.onLintDependencyChange);
      }
      for (const file of next) {
        if (!this.lintDependencies.has(file)) {
          fs.watchFile(file, { interval: 250, persistent: false }, this.onLintDependencyChange);
        }
      }
    }
    this.lintDependencies = next;
  }

  private async reloadLintConfig(): Promise<void> {
    this.initialLint = undefined;
    this.lint.stop();
    this.store.clearSource('oxlint');
    try {
      const dependencies = new Set<string>();
      this.oxlintRevision = hostOxlintRevision(this.workspace.paths.projectRoot, dependencies);
      this.watchLintDependencies(dependencies);
      const result = await ensureShadowOxlintConfig(this.workspace);
      this.configWarnings = result.warning ? [result.warning] : [];
      // A missing flat-config migration cannot certify a clean run under host lint rules.
      this.lintConfigError = result.warning && result.sourceConfig ? result.warning : undefined;
      if (!this.stopped && !this.lintConfigError) {
        this.lint.start(result.configPath);
        const scan = this.lint.lintFiles();
        this.initialLint = scan;
        void scan.then(() => {
          if (this.initialLint === scan) this.initialLint = undefined;
        });
      }
    } catch (error) {
      this.lintConfigError = error instanceof Error ? error.message : String(error);
    }
  }

  private restartTypecheck(): void {
    this.typecheck?.stop();
    this.typecheck = undefined;
    this.store.clearSource('ts7');
    this.store.clearSource('vue-tsc');
    this.typecheckConfigError = undefined;
    try {
      this.typecheck = new TypecheckProjects(this.workspace, this.store, {
        ts7Binary: this.options.ts7Binary,
        vueTscBinary: this.options.vueTscBinary,
      });
      this.typecheck.start();
    } catch (error) {
      this.typecheck?.stop();
      this.typecheck = undefined;
      this.typecheckConfigError = error instanceof Error ? error.message : String(error);
    }
  }
}

export function createDiagnosticsWorkspace(projectRoot: string, cachePath: string): DiagnosticsWorkspace {
  return {
    paths: {
      projectRoot, configDir: cachePath,
      oxlintConfigPath: path.join(cachePath, '.oxlintrc.json'),
      tsconfigShadowPath: path.join(cachePath, 'tsconfig.shadow.json'),
    },
    ensureInitialized() {
      // The plugin storage creates and validates this directory before starting the adapter.
    },
  };
}

import fs from 'node:fs';
import path from 'node:path';
import type { DiagnosticSource, EngineState, TypecheckFreshness, UnifiedDiagnostic } from '@shadow/protocol';
import type { DiagnosticsWorkspace, DiagnosticSink } from './host.js';
import { generateShadowTsconfig, projectConfigs } from './tsconfig-generator.js';
import { TypecheckEngine, type TypecheckEngineOptions } from './typecheck-engine.js';

export class TypecheckProjects {
  private readonly snapshots = new Map<string, string | undefined>();

  // Include solution-only nodes, which have no compiler watcher of their own.
  inputsChanged(): boolean {
    for (const [file, previous] of this.snapshots) {
      try {
        if ((fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : undefined) !== previous) return true;
      } catch { return true; }
    }
    return this.engines.some(engine => engine.hasDirtyJson());
  }

  private readonly engines: TypecheckEngine[];

  constructor(workspace: DiagnosticsWorkspace, store: DiagnosticSink, options: TypecheckEngineOptions) {
    const { projectRoot, configDir } = workspace.paths;
    const configs = projectConfigs(projectRoot, this.snapshots);
    const batches = new Map<string, UnifiedDiagnostic[]>();
    this.engines = (configs.length ? configs : [undefined]).map((config, index) => {
      const multiple = configs.length > 1;
      const dir = multiple ? path.join(configDir, 'project-' + index) : configDir;
      const scope: DiagnosticsWorkspace = multiple ? {
        paths: { ...workspace.paths, configDir: dir, tsconfigShadowPath: path.join(dir, 'tsconfig.shadow.json') },
        ensureInitialized() { fs.mkdirSync(dir, { recursive: true }); },
      } : workspace;
      const { sourceConfigPath } = generateShadowTsconfig(scope, {
        snapshots: this.snapshots,
        sourceTsconfigName: config && path.relative(projectRoot, config),
      });
      // Each watcher replaces only its own batch, including when it switches compilers.
      function publish(source: DiagnosticSource, items: UnifiedDiagnostic[]) {
        batches.set(source + index, items);
        store.replaceSourceDiagnostics(source, configs.flatMap((_, i) => batches.get(source + i) ?? []));
      }
      return new TypecheckEngine(scope, multiple ? {
        replaceSourceDiagnostics: publish, clearSource: source => publish(source, []),
      } : store, { ...options, fallbackTsconfigPath: sourceConfigPath, multiple });
    });
  }

  start() { for (const engine of this.engines) engine.start(); }
  stop() { for (const engine of this.engines) engine.stop(); }

  getState(): EngineState {
    const states = this.engines.map(engine => engine.getState());
    return states.find(state => state.status === 'error') ??
      states.find(state => !state.hasVerifiedResult) ?? states.find(state => state.status === 'fallback') ?? states[0];
  }

  async getFreshness(files?: string[], timeout?: number): Promise<TypecheckFreshness> {
    if (this.engines.length === 1) return this.engines[0].getFreshness(files, timeout);
    // A faster watcher can become stale while a slower one is still compiling.
    if (timeout !== 0) await Promise.all(this.engines.map(engine => engine.getFreshness(files, timeout)));
    const results = await Promise.all(this.engines.map(engine => engine.getFreshness(files, 0)));
    // An explicit file needs coverage by at least one current program.
    let missing = files;
    for (const result of results) {
      if (result.status === 'complete') missing = [];
      else if (result.status === 'not_covered' && result.diagnosticsCurrent && result.files) {
        const uncovered = result.files;
        missing = missing?.filter(file => uncovered.includes(file));
      } else return result;
    }
    return missing?.length
      ? { status: 'not_covered', diagnosticsCurrent: true, files: missing, detail: 'Requested files outside all TypeScript programs' }
      : { status: 'complete' };
  }
}

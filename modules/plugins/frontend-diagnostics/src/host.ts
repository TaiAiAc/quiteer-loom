import type { DiagnosticSource, UnifiedDiagnostic } from '@shadow/protocol';

export interface DiagnosticsWorkspace {
  paths: {
    projectRoot: string;
    configDir: string;
    oxlintConfigPath: string;
    tsconfigShadowPath: string;
  };
  ensureInitialized(): void;
}

export interface DiagnosticSink {
  normalizeFilePath(file: string): string;
  clearSource(source: DiagnosticSource): void;
  replaceSourceDiagnostics(source: DiagnosticSource, items: UnifiedDiagnostic[], preserve?: ReadonlySet<string>): void;
  replaceFilesForSource(source: DiagnosticSource, files: string[], items: UnifiedDiagnostic[]): void;
}

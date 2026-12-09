import type { DiagnosticSeverity, DiagnosticSource, DiagnosticSummary, UnifiedDiagnostic } from './diagnostic.js';

/**
 * IPC 通信协议（NDJSON over Unix Domain Socket / Windows Named Pipe）
 * 每条消息为单行 JSON + '\n'，确保毫秒级无缓冲开销。
 */

export type AgentCaller =
  | 'deepseek'
  | 'codex'
  | 'antigravity'
  | 'claude-code'
  | 'cursor'
  | 'hook-cli'
  | 'desktop'
  | 'unknown';

import type { FeishuTaskMethod } from './feishu-tasks.js';

export type IpcMethod =
  | 'plugin_command'
  | 'feishu_table_command'
  | FeishuTaskMethod
  | 'health'
  | 'get_diagnostics'
  | 'trigger_lint'
  | 'get_telemetry'
  | 'get_project_context'
  | 'get_file_impact'
  | 'check_ipc_bridge'
  | 'create_snapshot'
  | 'list_tasks'
  | 'get_task_packet'
  | 'manage_task_version'
  | 'list_sources'
  | 'save_source'
  | 'delete_source'
  | 'read_live_source'
  | 'read_lanhu_snapshot'
  | 'lanhu_catalog'
  | 'source_prompt_context'
  | 'pull_source'
  | 'document_login'
  | 'report_back_source'
  | 'list_todos'
  | 'add_todo'
  | 'add_todo_once'
  | 'update_todo'
  | 'update_todo_status'
  | 'delete_todo'
  | 'get_repo_map'
  | 'read_code_skeleton'
  | 'generate_release_notes'
  | 'list_file_locks'
  | 'check_file_locks'
  | 'acquire_file_locks'
  | 'release_file_locks'
  | 'scan_branch_overlaps'
  | 'shutdown';

export interface IpcRequest<P = unknown> {
  id: string;
  method: IpcMethod;
  params?: P;
}

export interface IpcError {
  code: string;
  message: string;
  incomplete?: true;
}

export interface IpcResponse<R = unknown> {
  id: string;
  ok: boolean;
  result?: R;
  error?: IpcError;
}

export interface GetDiagnosticsParams {
  /** Result of the preceding trigger_lint call. null means it succeeded. */
  lintFailure?: string | null;
  files?: string[];
  severities?: DiagnosticSeverity[];
  sources?: DiagnosticSource[];
  maxItems?: number;
  includeCompactText?: boolean;
  caller?: AgentCaller;
  /** When true, wait for the typecheck cycle that covers the just-saved/overwritten files. */
  fresh?: boolean;
  /** Optional timeout for `fresh` waits, in milliseconds. */
  freshTimeoutMs?: number;
}

/** Freshness of the typecheck data, independent of the diagnostic counts. */
export type TypecheckFreshness =
  | { status: 'complete' | 'not_applicable' }
  | {
      status: 'not_covered' | 'timeout' | 'checker_exited' | 'checker_unavailable' | 'unverified';
      detail: string;
      files?: string[];
      /** A fresh batch exists, but may not cover every requested file. */
      diagnosticsCurrent?: boolean;
      /** Lint errors that still apply when the typecheck data is incomplete. */
      lintErrorCount?: number;
    };

export interface GetDiagnosticsResult {
  /** Failure of the lint invocation associated with this request. */
  lintFailure?: string;
  summary: DiagnosticSummary;
  diagnostics: UnifiedDiagnostic[];
  compactText: string;
  engineStatus: EngineHealthMap;
  /** Present for fresh requests from daemons that report typecheck coverage. */
  typecheckFreshness?: TypecheckFreshness;
}

export interface TriggerLintParams {
  sessionId?: string;
  files?: string[];
  caller?: AgentCaller;
}

export interface TriggerLintResult {
  /** Failure of the lint invocation associated with this request. */
  lintFailure?: string;
  scannedFiles: string[];
  durationMs: number;
}

export interface EngineState {
  /** Typecheck has a completed, parsed watch result for a nonempty program. */
  hasVerifiedResult?: boolean;
  name: string;
  active: boolean;
  status: 'idle' | 'running' | 'ready' | 'fallback' | 'error' | 'disabled';
  lastUpdatedAt?: string;
  detail?: string;
}

export interface EngineHealthMap {
  lint: EngineState;
  typecheck: EngineState;
}

export interface DaemonHealthResult {
  ipcMethods?: IpcMethod[];
  lanhuCatalogActions?: string[];
  runtimePath?: string;
  pid: number;
  projectRoot: string;
  projectHash: string;
  shadowDir: string;
  socketPath: string;
  uptimeMs: number;
  engines: EngineHealthMap;
  summary: DiagnosticSummary;
}

export interface ActivityEvent {
  id: string;
  timestamp: string;
  caller: AgentCaller;
  tool: string;
  files: string[];
  durationMs: number;
  errorCount: number;
  warningCount: number;
  estimatedTokensSaved: number;
  status: 'ok' | 'errors' | 'loop-warning';
  note?: string;
}

export interface LoopAlert {
  file: string;
  code: string;
  message: string;
  repeatCount: number;
  lastCaller: AgentCaller;
  lastSeenAt: string;
  /** Files whose streak reached the warning threshold for this caller, code and message. */
  affectedFileCount?: number;
}

export interface ConvergencePoint {
  timestamp: string;
  errorCount: number;
  warningCount: number;
}

export interface TelemetrySnapshot {
  totalCalls: number;
  totalTokensSaved: number;
  avgLatencyMs: number;
  byCaller: Record<string, number>;
  convergenceHistory: ConvergencePoint[];
  loopAlerts: LoopAlert[];
  recentEvents: ActivityEvent[];
  acceptanceReady: boolean;
}

export interface ProjectContextSummary {
  projectName: string;
  projectRoot: string;
  frameworks: string[];
  keyDependencies: Record<string, string>;
  pathAliases: Record<string, string[]>;
  scripts: string[];
  compactText: string;
}

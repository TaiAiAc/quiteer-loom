export interface HistoryContext { project: string; cache: string }
export type DocumentKind = 'workspaces' | 'preferences' | 'todos' | 'sources';
export function projectContext(project?: string, cache?: string): HistoryContext;
export function currentHistoryCaller(): string;
export function beginOperation(ctx: HistoryContext, action: string, target: string, parent?: string): {
  checkpoint(remote: unknown): void;
  finish(status: 'success' | 'failed'): void;
};
export function asHistoryCaller<T>(caller: string, run: () => T): T;
export function traceOperation<T>(ctx: HistoryContext, action: string, target: string, run: () => T | Promise<T>): Promise<T>;
export function readDocument(ctx: HistoryContext, kind: DocumentKind): unknown;
export function saveDocument<T>(ctx: HistoryContext, kind: DocumentKind, before: unknown, after: T, action: string, target?: string): T;
export function atomicJson(file: string, data: unknown): void;
export function retainArchive(ctx: HistoryContext, taskId: string, version: { version: number }): void;
export function historyDirectory(ctx: HistoryContext): string;
export interface OperationEntry {
  id: string; project: string; action: string; target: string; caller: string; at: number; finished?: number;
  parent?: string; pluginId?: string; status: string; restorable: boolean;
}
export function listHistory(ctx: HistoryContext, filter?: { pluginId?: string; search?: string; status?: string; project?: string }, unreadable?: string[]): OperationEntry[];
export function previewRestore(ctx: HistoryContext, id: string): { token: string; conflicts: number; kind: string; targets: string[] };
export function restoreHistory(ctx: HistoryContext, id: string, confirmed: boolean, token?: string): { restored: boolean };
export function removeHistory(ctx: HistoryContext, id: string, confirmed: boolean): { removed: boolean };
export interface StoredRecordEntry { id: string; project: string; remote?: { undo: string; url: string; recordId: string; tableId: string; previous: Record<string,unknown>; after?: { stamp?: string } } }
export function lookupHistory(ctx: HistoryContext, id: string): StoredRecordEntry;
export function applyRemoteRestore(ctx: HistoryContext, id: string, run: (entry: StoredRecordEntry) => Promise<void>): Promise<{ restored: boolean }>;

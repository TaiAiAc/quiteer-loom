import { resolveCanonicalPath } from '../workspace/shadow-workspace.js';
import path from 'node:path';
import { PROJECT_DIAGNOSTIC_FILE } from '../../runtime/diagnostic-paths.mjs';
export { PROJECT_DIAGNOSTIC_FILE } from '../../runtime/diagnostic-paths.mjs';
import type {
  DiagnosticQueryOptions,
  DiagnosticSeverity,
  DiagnosticSource,
  DiagnosticSummary,
  UnifiedDiagnostic,
} from '@shadow/protocol';

export function isProjectLevelDiagnostic(file: string): boolean {
  return file === PROJECT_DIAGNOSTIC_FILE || file === '' || file === '.';
}

const SEVERITY_RANK: Record<DiagnosticSeverity, number> = {
  error: 0,
  warning: 1,
  info: 2,
};

/**
 * 内存统一诊断池：
 * - 按引擎来源（oxlint / ts7 / vue-tsc）与文件路径分桶存储
 * - 任一引擎增量刷新某文件时，不影响其他引擎在该文件上的诊断
 * - 查询时跨引擎去重、稳定排序并支持按文件/级别/来源过滤
 */
export class DiagnosticsStore {
  private readonly projectRoot: string;
  /** source -> (normalizedFile -> UnifiedDiagnostic[]) */
  private readonly buckets = new Map<DiagnosticSource, Map<string, UnifiedDiagnostic[]>>();

  constructor(projectRoot: string) {
    this.projectRoot = resolveCanonicalPath(projectRoot);
  }

  /**
   * 替换某个引擎的全量诊断（适用于 ts7 / vue-tsc --watch 完整编译轮次结束）
   */
  public replaceSourceDiagnostics(
    source: DiagnosticSource,
    items: UnifiedDiagnostic[],
    preserve: ReadonlySet<string> = new Set(),
  ): void {
    const fileMap = new Map<string, UnifiedDiagnostic[]>();
    for (const raw of items) {
      const normalized = this.normalizeDiagnostic(raw, source);
      if (preserve.has(normalized.file)) continue;
      const list = fileMap.get(normalized.file) ?? [];
      list.push(normalized);
      fileMap.set(normalized.file, list);
    }
    const previous = this.buckets.get(source);
    for (const file of preserve) {
      const diagnostics = previous?.get(file);
      if (diagnostics) fileMap.set(file, diagnostics);
    }
    this.buckets.set(source, fileMap);
  }

  /**
   * 增量替换某个引擎在指定文件集合上的诊断（适用于 oxlint 文件变动增量扫描）
   */
  public replaceFilesForSource(
    source: DiagnosticSource,
    targetFiles: string[],
    items: UnifiedDiagnostic[],
  ): void {
    let fileMap = this.buckets.get(source);
    if (!fileMap) {
      fileMap = new Map<string, UnifiedDiagnostic[]>();
      this.buckets.set(source, fileMap);
    }

    // 先清空本次被重新扫描的文件旧记录（即使本次 0 报错也要清掉已修复的旧报错）
    for (const f of targetFiles) {
      fileMap.delete(this.normalizeFilePath(f));
    }

    for (const raw of items) {
      const normalized = this.normalizeDiagnostic(raw, source);
      const list = fileMap.get(normalized.file) ?? [];
      list.push(normalized);
      fileMap.set(normalized.file, list);
    }
  }

  /**
   * 移除已删除文件在所有引擎下的诊断
   */
  public removeFile(filePath: string): void {
    const normalized = this.normalizeFilePath(filePath);
    for (const fileMap of this.buckets.values()) {
      fileMap.delete(normalized);
    }
  }

  public clearSource(source: DiagnosticSource): void {
    this.buckets.delete(source);
  }

  public clearAll(): void {
    this.buckets.clear();
  }

  /**
   * 查询聚合、去重、排序后的诊断列表
   */
  public query(options: DiagnosticQueryOptions = {}): UnifiedDiagnostic[] {
    const allowedSources = options.sources ? new Set(options.sources) : null;
    const allowedSeverities = options.severities
      ? new Set(options.severities)
      : new Set<DiagnosticSeverity>(['error', 'warning']);
    const allowedFiles =
      options.files && options.files.length > 0
        ? new Set(options.files.map((f) => this.normalizeFilePath(f)))
        : null;

    const dedup = new Map<string, UnifiedDiagnostic>();

    for (const [source, fileMap] of this.buckets.entries()) {
      if (allowedSources && !allowedSources.has(source)) {
        continue;
      }
      for (const [file, list] of fileMap.entries()) {
        if (
          allowedFiles &&
          !allowedFiles.has(file) &&
          !isProjectLevelDiagnostic(file)
        ) {
          continue;
        }
        for (const diag of list) {
          if (!allowedSeverities.has(diag.severity)) {
            continue;
          }
          const key = `${diag.file}:${diag.line}:${diag.column}:${diag.code}:${diag.message}`;
          if (!dedup.has(key)) {
            dedup.set(key, diag);
          }
        }
      }
    }

    const sorted = Array.from(dedup.values()).sort((a, b) => {
      if (a.file !== b.file) return a.file.localeCompare(b.file);
      if (a.line !== b.line) return a.line - b.line;
      if (a.column !== b.column) return a.column - b.column;
      if (a.severity !== b.severity) return SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
      return a.code.localeCompare(b.code);
    });

    const maxItems = options.maxItems ?? 100;
    return maxItems > 0 ? sorted.slice(0, maxItems) : sorted;
  }

  /**
   * 统计当前过滤集合（或全量）的诊断摘要
   */
  public summarize(diagnostics?: UnifiedDiagnostic[]): DiagnosticSummary {
    const items = diagnostics ?? this.query({ maxItems: 0, severities: ['error', 'warning', 'info'] });
    const files = new Set<string>();
    const bySource: Record<DiagnosticSource, number> = {
      oxlint: 0,
      ts7: 0,
      'vue-tsc': 0,
    };

    let errorCount = 0;
    let warningCount = 0;
    let infoCount = 0;

    for (const d of items) {
      files.add(d.file);
      bySource[d.source] = (bySource[d.source] ?? 0) + 1;
      if (d.severity === 'error') errorCount += 1;
      else if (d.severity === 'warning') warningCount += 1;
      else infoCount += 1;
    }

    return {
      totalFiles: files.size,
      errorCount,
      warningCount,
      infoCount,
      bySource,
    };
  }

  public normalizeFilePath(filePath: string): string {
    if (isProjectLevelDiagnostic(filePath)) {
      return PROJECT_DIAGNOSTIC_FILE;
    }
    const abs = path.isAbsolute(filePath)
      ? path.resolve(filePath)
      : path.resolve(this.projectRoot, filePath);
    const rel = path.relative(this.projectRoot, resolveCanonicalPath(abs));
    return rel.split(path.sep).join('/');
  }

  private normalizeDiagnostic(raw: UnifiedDiagnostic, source: DiagnosticSource): UnifiedDiagnostic {
    const projectLevel = isProjectLevelDiagnostic(raw.file) || raw.line === 0;
    return {
      ...raw,
      source,
      file: projectLevel ? PROJECT_DIAGNOSTIC_FILE : this.normalizeFilePath(raw.file),
      line: projectLevel ? 0 : Math.max(1, raw.line || 1),
      column: projectLevel ? 0 : Math.max(1, raw.column || 1),
      message: raw.message.replace(/\s+/g, ' ').trim(),
    };
  }
}

/**
 * 统一诊断数据模型
 * 聚合来自 oxlint / oxfmt / ts7(tsgo) / vue-tsc 等多路引擎的报错
 */

export type DiagnosticSource = 'oxlint' | 'oxfmt' | 'ts7' | 'vue-tsc';

export type DiagnosticSeverity = 'error' | 'warning' | 'info';

export interface UnifiedDiagnostic {
  /** 相对于宿主项目根目录的规范化路径（POSIX 斜杠，如 src/App.vue） */
  file: string;
  /** 1-based 行号 */
  line: number;
  /** 1-based 列号 */
  column: number;
  /** 规则名或错误码（如 TS2322, eslint/no-unused-vars, vue/valid-v-for） */
  code: string;
  /** 精简后的单行报错信息 */
  message: string;
  /** 严重级别 */
  severity: DiagnosticSeverity;
  /** 产生该诊断的引擎 */
  source: DiagnosticSource;
  /** 可选修复提示（仅在 verbose 模式下输出） */
  help?: string;
}

export interface DiagnosticSummary {
  totalFiles: number;
  errorCount: number;
  warningCount: number;
  infoCount: number;
  bySource: Record<DiagnosticSource, number>;
}

export interface DiagnosticQueryOptions {
  /** 仅查询指定文件（支持相对路径或绝对路径）；为空则返回全项目诊断 */
  files?: string[];
  /** 按严重级别过滤，默认返回 error + warning */
  severities?: DiagnosticSeverity[];
  /** 按引擎来源过滤 */
  sources?: DiagnosticSource[];
  /** 最大返回条数（防止上下文爆炸），默认 100 */
  maxItems?: number;
}

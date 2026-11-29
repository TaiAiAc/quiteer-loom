import type { UnifiedDiagnostic } from '@shadow/protocol';
import { isProjectLevelDiagnostic } from './store.js';

export interface FormatCompactOptions {
  /** 是否在顶部输出文件分组标题（默认 true） */
  groupByFile?: boolean;
  /** 单条报错信息最大字符数，防止极长 TS 泛型堆栈浪费 Token（默认 220） */
  maxMessageLength?: number;
  /** 若原始诊断被截断，传入总数以便追加提示行 */
  totalBeforeTruncation?: number;
}

/**
 * 将统一诊断压缩为面向 AI Agent 的极简纯文本：
 *
 * # src/App.vue (1E 1W)
 * 12:5 [TS2322] Type 'string' is not assignable to type 'number'.
 * 18:10 [eslint/no-unused-vars] 'count' is declared but never used.
 */
export function formatDiagnosticsCompact(
  diagnostics: UnifiedDiagnostic[],
  options: FormatCompactOptions = {},
): string {
  if (diagnostics.length === 0) {
    return 'OK: 0 diagnostics';
  }

  const groupByFile = options.groupByFile ?? true;
  const maxMessageLength = options.maxMessageLength ?? 220;

  if (!groupByFile) {
    const lines = diagnostics.map((d) => {
      const msg = truncateMessage(d.message, maxMessageLength);
      const sevTag = d.severity === 'warning' ? 'W ' : d.severity === 'info' ? 'I ' : '';
      if (isProjectLevelDiagnostic(d.file) || d.line === 0) {
        return `${d.file} ${sevTag}[${d.code}] ${msg}`;
      }
      return `${d.file}:${d.line}:${d.column} ${sevTag}[${d.code}] ${msg}`;
    });
    appendTruncationNote(lines, diagnostics.length, options.totalBeforeTruncation);
    return lines.join('\n');
  }

  const byFile = new Map<string, UnifiedDiagnostic[]>();
  for (const d of diagnostics) {
    const list = byFile.get(d.file) ?? [];
    list.push(d);
    byFile.set(d.file, list);
  }

  const sections: string[] = [];
  for (const [file, list] of byFile.entries()) {
    const errCount = list.filter((d) => d.severity === 'error').length;
    const warnCount = list.filter((d) => d.severity === 'warning').length;
    const badges: string[] = [];
    if (errCount > 0) badges.push(`${errCount}E`);
    if (warnCount > 0) badges.push(`${warnCount}W`);
    const header = badges.length > 0 ? `# ${file} (${badges.join(' ')})` : `# ${file}`;

    const rows = list.map((d) => {
      const msg = truncateMessage(d.message, maxMessageLength);
      const sevPrefix = d.severity === 'warning' ? '(warn) ' : d.severity === 'info' ? '(info) ' : '';
      if (isProjectLevelDiagnostic(d.file) || d.line === 0) {
        return `[${d.code}] ${sevPrefix}${msg}`;
      }
      return `${d.line}:${d.column} [${d.code}] ${sevPrefix}${msg}`;
    });

    sections.push([header, ...rows].join('\n'));
  }

  appendTruncationNote(sections, diagnostics.length, options.totalBeforeTruncation);
  return sections.join('\n\n');
}

function truncateMessage(message: string, maxLen: number): string {
  const singleLine = message.replace(/\s+/g, ' ').trim();
  if (singleLine.length <= maxLen) {
    return singleLine;
  }
  return `${singleLine.slice(0, maxLen - 1)}…`;
}

function appendTruncationNote(lines: string[], shown: number, total?: number): void {
  if (typeof total === 'number' && total > shown) {
    lines.push(`... (${total - shown} more diagnostics truncated; query specific files for details)`);
  }
}

import crypto from 'node:crypto';
import type {
  ActivityEvent,
  AgentCaller,
  ConvergencePoint,
  LoopAlert,
  TelemetrySnapshot,
  UnifiedDiagnostic,
} from '@shadow/protocol';

const MAX_EVENTS = 150;
const MAX_CONVERGENCE_POINTS = 24;
const LOOP_THRESHOLD = 3;

export interface RecordCallInput {
  caller?: AgentCaller;
  tool: string;
  files?: string[];
  durationMs: number;
  diagnostics?: UnifiedDiagnostic[];
  errorCount: number;
  warningCount: number;
  compactTextLength?: number;
  note?: string;
}

/**
 * AI 托管可观测性追踪器：
 * 1. 记录 Codex / Antigravity / Hook CLI 的每一次工具调用（时间、文件、耗时、结果）
 * 2. 估算影子压缩节省的上下文 Token 数
 * 3. 追踪错误收敛轨迹与「同一错误连续重复 >= 3 次」死循环预警
 */
export class TelemetryTracker {
  private events: ActivityEvent[] = [];
  private convergence: ConvergencePoint[] = [];
  private totalCalls = 0;
  private totalLatencyMs = 0;
  private totalTokensSaved = 0;
  private byCaller = new Map<string, number>();

  /** key: "file::code" -> 连续出现次数与最近上下文 */
  private streakMap = new Map<
    string,
    { file: string; code: string; message: string; count: number; caller: AgentCaller; seenAt: string }
  >();

  public record(input: RecordCallInput): ActivityEvent {
    const caller: AgentCaller = input.caller ?? 'unknown';
    const now = new Date().toISOString();

    this.totalCalls += 1;
    this.totalLatencyMs += Math.max(0, input.durationMs);
    this.byCaller.set(caller, (this.byCaller.get(caller) ?? 0) + 1);

    // 估算省下的 Token：原生 eslint/tsc 终端每条报错平均约 320 字符（含代码片段、ANSI、堆栈），极简压缩后约 65 字符
    const diagCount = input.errorCount + input.warningCount;
    const rawEstimateChars = diagCount > 0 ? diagCount * 320 + 180 : 120;
    const actualChars = input.compactTextLength ?? (diagCount > 0 ? diagCount * 65 : 18);
    const estimatedTokensSaved = Math.max(0, Math.round((rawEstimateChars - actualChars) / 4));
    this.totalTokensSaved += estimatedTokensSaved;

    // 更新错误连续重复计数，识别 Agent 死循环打转
    let hasLoopWarning = false;
    if (input.diagnostics) {
      const currentKeys = new Set<string>();
      for (const d of input.diagnostics) {
        if (d.severity !== 'error') continue;
        const key = `${d.file}::${d.code}`;
        currentKeys.add(key);
        const prev = this.streakMap.get(key);
        const nextCount = (prev?.count ?? 0) + 1;
        this.streakMap.set(key, {
          file: d.file,
          code: d.code,
          message: d.message,
          count: nextCount,
          caller,
          seenAt: now,
        });
        if (nextCount >= LOOP_THRESHOLD) {
          hasLoopWarning = true;
        }
      }

      // 若本次是全量检查或覆盖了某些文件，清除已修复错误的连续计数
      const scopedFiles =
        input.files && input.files.length > 0 ? new Set(input.files) : null;
      for (const [key, entry] of this.streakMap.entries()) {
        const inScope = !scopedFiles || scopedFiles.has(entry.file);
        if (inScope && !currentKeys.has(key)) {
          this.streakMap.delete(key);
        }
      }
    }

    const event: ActivityEvent = {
      id: crypto.randomUUID().slice(0, 8),
      timestamp: now,
      caller,
      tool: input.tool,
      files: input.files ?? [],
      durationMs: Math.max(0, Math.round(input.durationMs)),
      errorCount: input.errorCount,
      warningCount: input.warningCount,
      estimatedTokensSaved,
      status: hasLoopWarning ? 'loop-warning' : input.errorCount > 0 ? 'errors' : 'ok',
      note: input.note,
    };

    this.events.unshift(event);
    if (this.events.length > MAX_EVENTS) {
      this.events.length = MAX_EVENTS;
    }

    // 记录收敛曲线采样点
    this.convergence.push({
      timestamp: now,
      errorCount: input.errorCount,
      warningCount: input.warningCount,
    });
    if (this.convergence.length > MAX_CONVERGENCE_POINTS) {
      this.convergence.shift();
    }

    return event;
  }

  public getSnapshot(currentErrorCount: number): TelemetrySnapshot {
    const loopAlerts: LoopAlert[] = [];
    for (const entry of this.streakMap.values()) {
      if (entry.count >= LOOP_THRESHOLD) {
        loopAlerts.push({
          file: entry.file,
          code: entry.code,
          message: entry.message,
          repeatCount: entry.count,
          lastCaller: entry.caller,
          lastSeenAt: entry.seenAt,
        });
      }
    }
    loopAlerts.sort((a, b) => b.repeatCount - a.repeatCount);

    const byCallerObj: Record<string, number> = {};
    for (const [k, v] of this.byCaller.entries()) {
      byCallerObj[k] = v;
    }

    return {
      totalCalls: this.totalCalls,
      totalTokensSaved: this.totalTokensSaved,
      avgLatencyMs: this.totalCalls > 0 ? Math.round(this.totalLatencyMs / this.totalCalls) : 0,
      byCaller: byCallerObj,
      convergenceHistory: [...this.convergence],
      loopAlerts,
      recentEvents: this.events.slice(0, 40),
      acceptanceReady: this.totalCalls > 0 && currentErrorCount === 0,
    };
  }
}

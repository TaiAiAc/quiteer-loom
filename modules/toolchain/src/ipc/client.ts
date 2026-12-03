import crypto from 'node:crypto';
import net from 'node:net';
import type {
  DaemonHealthResult,
  GetDiagnosticsParams,
  GetDiagnosticsResult,
  IpcMethod,
  IpcRequest,
  IpcResponse,
  TriggerLintParams,
  TriggerLintResult,
} from '@shadow/protocol';

export class IpcMethodNotFound extends Error {}

export interface IpcClientOptions {
  timeoutMs?: number;
}

/**
 * 毫秒级 IPC 客户端（Unix Domain Socket / Windows Named Pipe）
 */
export class IpcClient {
  private readonly socketPath: string;
  private readonly timeoutMs: number;

  constructor(socketPath: string, options: IpcClientOptions = {}) {
    this.socketPath = socketPath;
    this.timeoutMs = options.timeoutMs ?? 2_000;
  }

  public async call<R = unknown, P = unknown>(method: IpcMethod, params?: P, timeoutMs = this.timeoutMs): Promise<R> {
    const req: IpcRequest<P> = {
      id: crypto.randomUUID(),
      method,
      params,
    };

    return new Promise<R>((resolve, reject) => {
      const socket = net.createConnection(this.socketPath);
      socket.setEncoding('utf8');

      let settled = false;
      let buffer = '';

      const finish = (fn: () => void): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        socket.destroy();
        fn();
      };

      const timer = setTimeout(() => {
        const hint = method === 'report_back_source' ? '。回填结果未知，请先核对原表再重试。' : '';
        finish(() => reject(new Error(`IPC request '${method}' timed out after ${timeoutMs}ms${hint}`)));
      }, timeoutMs);

      socket.on('connect', () => {
        socket.write(`${JSON.stringify(req)}\n`);
      });

      socket.on('data', (chunk: string) => {
        buffer += chunk;
        const idx = buffer.indexOf('\n');
        if (idx === -1) return;

        const line = buffer.slice(0, idx).trim();
        try {
          const resp = JSON.parse(line) as IpcResponse<R>;
          if (resp.id !== req.id) throw new Error(`IPC response ID mismatch for '${method}'`);
          if (resp.ok) {
            finish(() => resolve(resp.result as R));
          } else {
            const message = resp.error?.message ?? `IPC method '${method}' failed`;
            finish(() => reject(resp.error?.code === 'METHOD_NOT_FOUND' ? new IpcMethodNotFound(message) : new Error(message)));
          }
        } catch (err) {
          finish(() => reject(err));
        }
      });

      socket.on('close', () => {
        finish(() => reject(new Error(`IPC connection closed before a complete response to '${method}'`)));
      });

      socket.on('error', (err) => {
        finish(() => reject(err));
      });
    });
  }

  public async isDaemonRunning(): Promise<boolean> {
    try {
      await this.health();
      return true;
    } catch {
      return false;
    }
  }

  public health(): Promise<DaemonHealthResult> {
    return this.call<DaemonHealthResult>('health');
  }

  public getDiagnostics(params?: GetDiagnosticsParams): Promise<GetDiagnosticsResult> {
    return this.call<GetDiagnosticsResult, GetDiagnosticsParams>('get_diagnostics', params);
  }

  public triggerLint(params?: TriggerLintParams): Promise<TriggerLintResult> {
    return this.call<TriggerLintResult, TriggerLintParams>('trigger_lint', params);
  }

  public shutdown(): Promise<{ stopping: boolean }> {
    return this.call<{ stopping: boolean }>('shutdown', undefined, 10_000);
  }
}

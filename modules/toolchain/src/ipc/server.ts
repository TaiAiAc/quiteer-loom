import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import type { IpcMethod, IpcRequest, IpcResponse } from '@shadow/protocol';
import { PluginError } from '@shadow/protocol';
import { asHistoryCaller } from '../../runtime/operation-history.mjs';

export type IpcHandler = (params: unknown) => Promise<unknown> | unknown;

/**
 * 基于 Unix Domain Socket / Windows Named Pipe 的轻量级 NDJSON IPC 服务端。
 * 支持毫秒级并发查询，供 shadow-check Hook CLI 与 MCP Server 共用。
 */
export class IpcServer {
  private readonly socketPath: string;
  private readonly handlers = new Map<IpcMethod, IpcHandler>();
  private server: net.Server | null = null;

  constructor(socketPath: string, private readonly around?: (method: IpcMethod, params: unknown, run: () => unknown) => unknown) {
    this.socketPath = socketPath;
  }

  public registeredMethods(): IpcMethod[] {
    return [...this.handlers.keys()];
  }

  public register(method: IpcMethod, handler: IpcHandler): void {
    this.handlers.set(method, handler);
  }

  public async start(): Promise<void> {
    if (process.platform !== 'win32') {
      fs.mkdirSync(path.dirname(this.socketPath), { recursive: true });
      // 清理上次异常退出遗留的陈旧 socket 文件
      if (fs.existsSync(this.socketPath)) {
        if (!fs.lstatSync(this.socketPath).isSocket()) throw new Error('IPC path already exists');
        await new Promise<void>((resolve, reject) => {
          const probe = net.createConnection(this.socketPath);
          probe.once('connect', () => { probe.destroy(); reject(new Error('Daemon already listening')); });
          probe.once('error', err => (err as NodeJS.ErrnoException).code === 'ECONNREFUSED' ? resolve() : reject(err));
        });
        fs.unlinkSync(this.socketPath);
      }
    }

    await new Promise<void>((resolve, reject) => {
      const srv = net.createServer((socket) => this.handleConnection(socket));
      srv.on('error', reject);
      srv.listen(this.socketPath, () => {
        srv.off('error', reject);
        this.server = srv;
        resolve();
      });
    });
  }

  public async stop(): Promise<void> {
    if (!this.server) return;
    const srv = this.server;
    this.server = null;

    await new Promise<void>((resolve) => {
      srv.close(() => resolve());
    });


  }

  private handleConnection(socket: net.Socket): void {
    socket.setEncoding('utf8');
    let buffer = '';

    socket.on('data', (chunk: string) => {
      buffer += chunk;
      let idx = buffer.indexOf('\n');
      while (idx !== -1) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (line.length > 0) {
          void this.dispatchLine(socket, line);
        }
        idx = buffer.indexOf('\n');
      }
    });

    socket.on('error', () => {
      // 客户端提前断开时静默忽略，不影响守护进程稳定性
    });
  }

  private async dispatchLine(socket: net.Socket, line: string): Promise<void> {
    let req: IpcRequest;
    try {
      req = JSON.parse(line) as IpcRequest;
    } catch {
      this.writeResponse(socket, {
        id: 'unknown',
        ok: false,
        error: { code: 'INVALID_JSON', message: 'Malformed NDJSON request' },
      });
      return;
    }

    const handler = this.handlers.get(req.method);
    if (!handler) {
      this.writeResponse(socket, {
        id: req.id,
        ok: false,
        error: { code: 'METHOD_NOT_FOUND', message: `Unsupported IPC method: ${req.method}` },
      });
      return;
    }

    try {
      const params = req.params as { caller?: string } | undefined;
      const run = () => handler(req.params);
      const result = await asHistoryCaller(params?.caller || 'cli', () => this.around ? this.around(req.method, req.params, run) : run());
      this.writeResponse(socket, { id: req.id, ok: true, result });
    } catch (err) {
      this.writeResponse(socket, {
        id: req.id,
        ok: false,
        error: err instanceof PluginError ? err.failure() : {
          code: 'INTERNAL_ERROR',
          message: err instanceof Error ? err.message : String(err),
        },
      });
    }
  }

  private writeResponse(socket: net.Socket, response: IpcResponse): void {
    if (!socket.destroyed && socket.writable) {
      socket.write(`${JSON.stringify(response)}\n`);
    }
  }
}

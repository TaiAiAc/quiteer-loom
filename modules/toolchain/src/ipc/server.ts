import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import type { IpcMethod, IpcRequest, IpcResponse } from '@shadow/protocol';

function isEndpointLive(socketPath: string, timeoutMs = 200): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.createConnection(socketPath);
    let settled = false;
    const done = (ok: boolean): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(ok);
    };
    const timer = setTimeout(() => done(false), timeoutMs);
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

export type IpcHandler = (params: unknown) => Promise<unknown> | unknown;

/**
 * 基于 Unix Domain Socket / Windows Named Pipe 的轻量级 NDJSON IPC 服务端。
 * 支持毫秒级并发查询，供 shadow-check Hook CLI 与 MCP Server 共用。
 */
export class IpcServer {
  private readonly socketPath: string;
  private readonly handlers = new Map<IpcMethod, IpcHandler>();
  private server: net.Server | null = null;
  private listenInode: { dev: number; ino: number } | null = null;

  constructor(socketPath: string) {
    this.socketPath = socketPath;
  }

  public register(method: IpcMethod, handler: IpcHandler): void {
    this.handlers.set(method, handler);
  }

  public async start(): Promise<void> {
    if (process.platform !== 'win32') {
      fs.mkdirSync(path.dirname(this.socketPath), { recursive: true });
      // Only remove a leftover stale endpoint. Never unlink a socket that is
      // still serving another live daemon.
      if (fs.existsSync(this.socketPath)) {
        if (await isEndpointLive(this.socketPath)) {
          throw Object.assign(new Error(`IPC endpoint already in use: ${this.socketPath}`), {
            code: 'EADDRINUSE',
          });
        }
        fs.rmSync(this.socketPath, { force: true });
      }
    }

    await new Promise<void>((resolve, reject) => {
      const srv = net.createServer((socket) => this.handleConnection(socket));
      srv.on('error', reject);
      srv.listen(this.socketPath, () => {
        srv.off('error', reject);
        this.server = srv;
        if (process.platform !== 'win32') {
          try {
            const st = fs.statSync(this.socketPath);
            this.listenInode = { dev: st.dev, ino: st.ino };
          } catch {
            this.listenInode = null;
          }
        }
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

    // Only unlink the socket we bound. If another instance already replaced
    // the path with a new endpoint, leave that serving endpoint alone.
    if (process.platform !== 'win32') {
      try {
        if (this.listenInode) {
          const st = fs.statSync(this.socketPath);
          if (st.dev === this.listenInode.dev && st.ino === this.listenInode.ino) {
            fs.rmSync(this.socketPath, { force: true });
          }
        }
      } catch {
        // path already gone or replaced
      }
      this.listenInode = null;
    }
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
      const result = await handler(req.params);
      this.writeResponse(socket, { id: req.id, ok: true, result });
    } catch (err) {
      this.writeResponse(socket, {
        id: req.id,
        ok: false,
        error: {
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

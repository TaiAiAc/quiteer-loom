import fs from 'node:fs';
import path from 'node:path';

/**
 * Per-workspace exclusive start lock (mkdir is atomic on Unix and Windows).
 * Held only while a process is becoming the serving daemon. A live daemon is
 * detected by the caller via real IPC, not by this lock file alone.
 */
export class DaemonStartLock {
  public readonly lockDir: string;
  public readonly pidFile: string;
  private held = false;

  constructor(workspaceRootDir: string) {
    this.lockDir = path.join(workspaceRootDir, 'daemon.start.lock');
    this.pidFile = path.join(this.lockDir, 'pid');
  }

  public async acquire(opts: {
    timeoutMs: number;
    isLive: () => Promise<boolean>;
  }): Promise<'acquired' | 'attached'> {
    const deadline = Date.now() + Math.max(50, opts.timeoutMs);
    while (Date.now() <= deadline) {
      if (await opts.isLive()) {
        return 'attached';
      }
      try {
        fs.mkdirSync(path.dirname(this.lockDir), { recursive: true });
        fs.mkdirSync(this.lockDir);
        fs.writeFileSync(this.pidFile, `${process.pid}\n`, 'utf8');
        this.held = true;
        if (await opts.isLive()) {
          this.release();
          return 'attached';
        }
        return 'acquired';
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code !== 'EEXIST') throw err;
        if (await opts.isLive()) {
          return 'attached';
        }
        if (this.isStale()) {
          this.breakStale();
          continue;
        }
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
    }
    if (await opts.isLive()) {
      return 'attached';
    }
    throw new Error(`Timed out after ${opts.timeoutMs}ms waiting for daemon start lock at ${this.lockDir}`);
  }

  public isHeld(): boolean {
    return this.held;
  }

  public isStale(): boolean {
    try {
      const raw = fs.readFileSync(this.pidFile, 'utf8').trim();
      const pid = Number.parseInt(raw, 10);
      if (!Number.isFinite(pid) || pid <= 0) return true;
      if (pid === process.pid) return false;
      try {
        process.kill(pid, 0);
      } catch {
        return true;
      }
      if (process.platform === 'linux') {
        try {
          const cmd = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8');
          const looksLikeDaemon =
            cmd.includes('daemon-cli') || cmd.includes('shadow-daemon') || cmd.includes('ShadowToolchainDaemon');
          if (!looksLikeDaemon) return true;
        } catch {
          return true;
        }
      }
      return false;
    } catch {
      return true;
    }
  }

  public breakStale(): void {
    try {
      fs.rmSync(this.lockDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }

  public release(): void {
    if (!this.held) return;
    this.held = false;
    try {
      const raw = fs.readFileSync(this.pidFile, 'utf8').trim();
      if (Number.parseInt(raw, 10) !== process.pid) return;
    } catch {
      return;
    }
    try {
      fs.rmSync(this.lockDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
}

export class AlreadyRunningError extends Error {
  public readonly health: { pid: number; socketPath: string };

  constructor(health: { pid: number; socketPath: string }) {
    super(`Shadow Toolchain Daemon already running (pid=${health.pid}, socket=${health.socketPath})`);
    this.name = 'AlreadyRunningError';
    this.health = health;
  }
}

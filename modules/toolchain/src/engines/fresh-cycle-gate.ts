import fs from 'node:fs';
import path from 'node:path';

/**
 * Binds a fresh/flash diagnostics read to the typecheck cycle that
 * observed a save or overwrite, not to a previous cycle or a fixed timer.
 *
 * A completed watch cycle covers a cutoff (typically a file mtime) only when
 * that cycle *started* at or after the cutoff. A cycle that was already in
 * flight when the file was saved is treated as the previous, stale round.
 */
export class FreshCycleGate {
  private compiling = false;
  private currentCycleStartedAt: number | null = null;
  private lastCycleStartedAt: number | null = null;
  private lastCycleCompletedAt: number | null = null;
  private waiters: Array<{ readCutoff: () => number; resolve: (bound: boolean) => void }> = [];

  public reset(): void {
    this.compiling = false;
    this.currentCycleStartedAt = null;
    this.lastCycleStartedAt = null;
    this.lastCycleCompletedAt = null;
    // In-flight waiters stay parked until a later cycle covers them or they time out.
  }

  /** The bound checker has ended; there is no future cycle to wait for. */
  public abort(): void {
    this.reset();
    for (const waiter of this.waiters.splice(0)) waiter.resolve(false);
  }

  public isCompiling(): boolean {
    return this.compiling;
  }

  public getLastCycleStartedAt(): number | null {
    return this.lastCycleStartedAt;
  }

  public getLastCycleCompletedAt(): number | null {
    return this.lastCycleCompletedAt;
  }

  /**
   * A cycle is bound to the save/overwrite cutoff only if compilation started
   * at or after that cutoff, so results cannot come from a previous round.
   */
  public isBoundTo(cutoffMs: number): boolean {
    return this.lastCycleStartedAt != null && this.lastCycleStartedAt >= cutoffMs;
  }

  public onWatchStart(startedAt: number = Date.now()): void {
    this.compiling = true;
    this.currentCycleStartedAt = startedAt;
  }

  public onBatchComplete(completedAt: number = Date.now()): void {
    const startedAt = this.currentCycleStartedAt ?? completedAt;
    this.compiling = false;
    this.lastCycleStartedAt = startedAt;
    this.lastCycleCompletedAt = completedAt;
    this.currentCycleStartedAt = null;

    const stillWaiting: typeof this.waiters = [];
    for (const waiter of this.waiters) {
      if (this.isBoundTo(waiter.readCutoff())) {
        waiter.resolve(true);
      } else {
        stillWaiting.push(waiter);
      }
    }
    this.waiters = stillWaiting;
  }

  /**
   * Resolves true once a cycle that started at or after cutoffMs has completed.
   * Resolves false if the timeout elapses first. Not a fixed-timer "sleep then read".
   */
  public waitForCutoff(cutoff: number | (() => number), timeoutMs: number): Promise<boolean> {
    const readCutoff = typeof cutoff === 'function' ? cutoff : () => cutoff;
    if (this.isBoundTo(readCutoff())) {
      return Promise.resolve(true);
    }

    return new Promise((resolve) => {
      const waiter = {
        readCutoff,
        resolve: (bound: boolean) => {
          clearTimeout(timer);
          resolve(bound);
        },
      };
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter((item) => item !== waiter);
        resolve(false);
      }, timeoutMs);
      this.waiters.push(waiter);
    });
  }
}

export const DEFAULT_FRESH_WAIT_TIMEOUT_MS = 15_000;

/**
 * File mtimes/ctimes can be stamped from a coarse kernel clock and lag
 * Date.now(). Do not reuse a watch cycle when its start and a subsequent
 * write fall in the same filesystem clock tick. The watcher already debounces
 * incremental compilation; this margin adds no fixed sleep per check.
 */
export const FRESH_FILE_CLOCK_MARGIN_MS = 8;

export const TYPECHECK_FRESH_EXTS = new Set([
  '.ts',
  '.tsx',
  '.mts',
  '.cts',
  '.vue',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
]);

const TYPECHECK_FRESH_CONFIGS = new Set([
  'tsconfig.json',
  'tsconfig.app.json',
  'tsconfig.web.json',
  'package.json',
]);

const FRESH_WALK_IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'dist-electron',
  'out',
  'build',
  '.cache',
]);

export function safeMtimeMs(filePath: string): number {
  try {
    const stat = fs.statSync(filePath);
    return Math.max(stat.mtimeMs, stat.ctimeMs);
  } catch {
    return 0;
  }
}

/**
 * Cutoff for binding a fresh read: the latest mtime of the just-saved files,
 * or of typecheck-relevant sources and tsconfig files when no file list is given.
 */
export function collectTypecheckFreshCutoffMs(
  projectRoot: string, files?: string[], programFiles?: ReadonlySet<string>, generatedInputs?: ReadonlyMap<string, number>,
): number {
  let maxMtime = 0;
  const visit = (target: string): void => {
    maxMtime = Math.max(maxMtime, safeMtimeMs(target));
  };

  // A change to an imported source can change diagnostics in an untouched consumer.
  // --listFiles includes imports outside the project as well as declaration files.
  for (const input of programFiles ?? []) {
    // A deleted input from the previous program needs a new batch too.
    const stamp = safeMtimeMs(input);
    // vue-tsc can rewrite its own global declarations during compilation.
    // A later edit or deletion must still invalidate the completed batch.
    if (stamp && generatedInputs?.get(input) === stamp) continue;
    maxMtime = Math.max(maxMtime, stamp || Date.now());
  }
  const root = path.resolve(projectRoot);

  if (files && files.length > 0) {
    for (const file of files) {
      visit(path.isAbsolute(file) ? file : path.resolve(root, file));
    }
    for (const name of TYPECHECK_FRESH_CONFIGS) {
      visit(path.join(root, name));
    }
    return maxMtime;
  }

  const walk = (dir: string, depth: number): void => {
    if (depth > 8) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.') && entry.name !== '.') {
        continue;
      }
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (FRESH_WALK_IGNORED_DIRS.has(entry.name)) continue;
        walk(full, depth + 1);
        continue;
      }
      if (!entry.isFile()) continue;
      const ext = path.extname(entry.name);
      if (
        TYPECHECK_FRESH_EXTS.has(ext) ||
        TYPECHECK_FRESH_CONFIGS.has(entry.name) ||
        entry.name.startsWith('tsconfig')
      ) {
        visit(full);
      }
    }
  };

  walk(root, 0);
  return maxMtime;
}

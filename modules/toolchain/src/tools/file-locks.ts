import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { ShadowWorkspace } from '../workspace/shadow-workspace.js';

export interface FileLeaseLock {
  file: string;
  sessionId: string;
  caller: string;
  taskHint?: string;
  acquiredAt: string;
  expiresAt: number;
}

export interface FileLockConflict {
  file: string;
  ownerSessionId: string;
  ownerCaller: string;
  taskHint?: string;
  remainingSeconds: number;
}

export interface ReleaseLocksResult {
  locks: FileLeaseLock[];
  releasedFiles: string[];
}

export interface WorktreeSummary {
  path: string;
  branch: string;
  changedFiles: string[];
}

export interface BranchOverlapReport {
  worktrees: WorktreeSummary[];
  overlappingFiles: Array<{ file: string; branches: string[] }>;
  compactText: string;
}

const DEFAULT_LOCK_TTL_MS = 10 * 60 * 1000;

function locksFilePath(workspace: ShadowWorkspace): string {
  return path.join(workspace.paths.rootDir, 'locks.json');
}

function normalizeRelFile(projectRoot: string, rawFile: string): string {
  const trimmed = rawFile.trim();
  if (!trimmed) return '';
  const abs = path.isAbsolute(trimmed) ? trimmed : path.resolve(projectRoot, trimmed);
  const rel = path.relative(projectRoot, abs).replace(/\\/g, '/');
  return rel.startsWith('..') ? trimmed.replace(/\\/g, '/') : rel;
}

function readRawLocks(workspace: ShadowWorkspace): FileLeaseLock[] {
  const file = locksFilePath(workspace);
  if (!fs.existsSync(file)) return [];
  try {
    return parseRawLocks(fs.readFileSync(file, 'utf8'));
  } catch {
    return [];
  }
}

/**
 * Write `locks.json` via a same-directory temp file and rename so a concurrent
 * reader always observes the previous or next complete document. POSIX rename
 * is atomic. On Windows, if replace fails, the temp file is cleaned up and the
 * error is surfaced (this helper does not leave a zero-byte target behind).
 */
export function atomicWriteFile(filePath: string, data: string): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(
    dir,
    `.${path.basename(filePath)}.${process.pid}.${crypto.randomBytes(8).toString('hex')}.tmp`,
  );
  try {
    const fd = fs.openSync(tmp, 'wx');
    try {
      fs.writeFileSync(fd, data, 'utf8');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    try {
      fs.renameSync(tmp, filePath);
    } catch (err) {
      if (process.platform === 'win32') {
        try {
          fs.rmSync(filePath, { force: true });
        } catch {
          // ignore
        }
        fs.renameSync(tmp, filePath);
      } else {
        throw err;
      }
    }
  } catch (err) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      // ignore
    }
    throw err;
  }
}

function writeRawLocks(workspace: ShadowWorkspace, locks: FileLeaseLock[]): void {
  workspace.ensureInitialized();
  atomicWriteFile(locksFilePath(workspace), JSON.stringify(locks, null, 2) + '\n');
}

export function listActiveFileLocks(workspace: ShadowWorkspace): FileLeaseLock[] {
  const file = locksFilePath(workspace);
  let raw = '';
  try {
    if (fs.existsSync(file)) {
      raw = fs.readFileSync(file, 'utf8');
    }
  } catch {
    return [];
  }
  const active = parseRawLocks(raw);
  // Readers must not write just to refresh. Only persist a prune when the
  // on-disk document parsed and contained expired entries.
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length !== active.length) {
        writeRawLocks(workspace, active);
      }
    } catch {
      // Leave a transient unreadable file for the next complete writer/rename.
    }
  }
  return active;
}

function parseRawLocks(raw: string): FileLeaseLock[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const now = Date.now();
    return (parsed as FileLeaseLock[]).filter((l) => l && l.file && Number(l.expiresAt) > now);
  } catch {
    return [];
  }
}

export function checkFileLockConflicts(
  workspace: ShadowWorkspace,
  input: { sessionId: string; files: string[] },
): { ok: boolean; conflicts: FileLockConflict[] } {
  const active = readRawLocks(workspace);
  const now = Date.now();
  const normalized = input.files
    .map((f) => normalizeRelFile(workspace.paths.projectRoot, f))
    .filter(Boolean);

  const conflicts: FileLockConflict[] = [];
  for (const file of normalized) {
    const existing = active.find((l) => l.file === file && l.sessionId !== input.sessionId);
    if (existing) {
      conflicts.push({
        file,
        ownerSessionId: existing.sessionId,
        ownerCaller: existing.caller,
        taskHint: existing.taskHint,
        remainingSeconds: Math.max(1, Math.round((existing.expiresAt - now) / 1000)),
      });
    }
  }
  return { ok: conflicts.length === 0, conflicts };
}

export function acquireFileLocks(
  workspace: ShadowWorkspace,
  input: {
    sessionId: string;
    caller: string;
    files: string[];
    taskHint?: string;
    ttlMs?: number;
  },
): { ok: boolean; locks: FileLeaseLock[]; conflicts: FileLockConflict[] } {
  const check = checkFileLockConflicts(workspace, {
    sessionId: input.sessionId,
    files: input.files,
  });
  if (!check.ok) {
    return { ok: false, locks: readRawLocks(workspace), conflicts: check.conflicts };
  }

  const now = Date.now();
  const ttl = Math.max(30_000, input.ttlMs ?? DEFAULT_LOCK_TTL_MS);
  const active = readRawLocks(workspace);
  const normalized = input.files
    .map((f) => normalizeRelFile(workspace.paths.projectRoot, f))
    .filter(Boolean);

  for (const file of normalized) {
    const idx = active.findIndex((l) => l.file === file);
    const entry: FileLeaseLock = {
      file,
      sessionId: input.sessionId,
      caller: input.caller,
      taskHint: input.taskHint?.trim() || undefined,
      acquiredAt: new Date(now).toISOString(),
      expiresAt: now + ttl,
    };
    if (idx >= 0) active[idx] = entry;
    else active.unshift(entry);
  }

  writeRawLocks(workspace, active);
  return { ok: true, locks: active, conflicts: [] };
}

/**
 * 明确三种释放语义：
 * 1. all === true：释放全部锁；
 * 2. 同时传 sessionId 与 file：仅释放该会话持有的指定文件锁（绝不误解该会话的其他文件）；
 * 3. 仅传 file：释放指定文件锁；仅传 sessionId：释放该会话持有的全部锁。
 */
export function releaseFileLocksDetailed(
  workspace: ShadowWorkspace,
  input: { file?: string; sessionId?: string; all?: boolean },
): ReleaseLocksResult {
  const active = readRawLocks(workspace);
  if (input.all) {
    writeRawLocks(workspace, []);
    return { locks: [], releasedFiles: active.map((l) => l.file) };
  }

  const targetFile = input.file ? normalizeRelFile(workspace.paths.projectRoot, input.file) : null;
  const targetSession = input.sessionId?.trim() || null;

  if (!targetFile && !targetSession) {
    return { locks: active, releasedFiles: [] };
  }

  const remaining: FileLeaseLock[] = [];
  const releasedFiles: string[] = [];

  for (const lock of active) {
    let shouldRelease = false;
    if (targetFile && targetSession) {
      shouldRelease = lock.file === targetFile && lock.sessionId === targetSession;
    } else if (targetFile) {
      shouldRelease = lock.file === targetFile;
    } else if (targetSession) {
      shouldRelease = lock.sessionId === targetSession;
    }

    if (shouldRelease) {
      releasedFiles.push(lock.file);
    } else {
      remaining.push(lock);
    }
  }

  writeRawLocks(workspace, remaining);
  return { locks: remaining, releasedFiles };
}

export function releaseFileLocks(
  workspace: ShadowWorkspace,
  input: { file?: string; sessionId?: string; all?: boolean },
): FileLeaseLock[] {
  return releaseFileLocksDetailed(workspace, input).locks;
}

export function formatLocksCompact(locks: FileLeaseLock[]): string {
  if (locks.length === 0) return '[File Locks: 0 active]';
  const now = Date.now();
  const lines = [`[File Locks: ${locks.length} active]`];
  for (const l of locks) {
    const mins = Math.max(1, Math.ceil((l.expiresAt - now) / 60_000));
    const hint = l.taskHint ? ` (${l.taskHint})` : '';
    lines.push(`- ${l.file} <- ${l.caller}:${l.sessionId} (~${mins}m left)${hint}`);
  }
  return lines.join('\n');
}

function safeGitRaw(cwd: string, args: string[]): string {
  try {
    return execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 4000,
    });
  } catch {
    return '';
  }
}

function safeGit(cwd: string, args: string[]): string {
  return safeGitRaw(cwd, args).trim();
}

/**
 * 使用 `git status --porcelain=v1 -z` 按 NUL 记录严格解析，保留首行状态空格（避免 ` M alpha.ts` 被 trim 截成 `lpha.ts`）
 */
export function parsePorcelainV1Z(rawOutput: string): string[] {
  const files: string[] = [];
  const records = rawOutput.split('\0');
  for (let i = 0; i < records.length; i += 1) {
    const rec = records[i];
    if (!rec || rec.length < 4) continue;
    const x = rec[0];
    const y = rec[1];
    const filePath = rec.slice(3).replace(/\\/g, '/');
    if (filePath) {
      files.push(filePath);
    }
    // Rename / Copy 在 -z 模式下会紧跟一条原路径记录，一并纳入并跳过消费
    if (x === 'R' || x === 'C' || y === 'R' || y === 'C') {
      const origPath = records[i + 1];
      if (origPath) {
        files.push(origPath.replace(/\\/g, '/'));
        i += 1;
      }
    }
  }
  return files;
}

/**
 * 多分支 / Worktree 重叠文件红灯扫描（纯只读 git 命令，零侵入宿主仓库）
 */
export function scanBranchFileOverlaps(projectRoot: string): BranchOverlapReport {
  const rawWt = safeGit(projectRoot, ['worktree', 'list', '--porcelain']);
  const worktrees: WorktreeSummary[] = [];

  if (rawWt) {
    const baseBranch = safeGit(projectRoot, ['rev-parse', '--verify', 'main'])
      ? 'main'
      : safeGit(projectRoot, ['rev-parse', '--verify', 'master'])
        ? 'master'
        : '';

    const blocks = rawWt.split(/\n\n+/);
    for (const block of blocks) {
      const pathMatch = block.match(/^worktree\s+(.+)$/m);
      if (!pathMatch) continue;
      const wtPath = pathMatch[1].trim();
      const branchMatch = block.match(/^branch\s+refs\/heads\/(.+)$/m);
      const branch = branchMatch ? branchMatch[1].trim() : 'detached';

      const statusRaw = safeGitRaw(wtPath, ['status', '--porcelain=v1', '-z']);
      const files = new Set<string>(parsePorcelainV1Z(statusRaw));

      if (baseBranch && branch !== baseBranch) {
        const diffRaw = safeGitRaw(wtPath, ['diff', '--name-only', '-z', `${baseBranch}...HEAD`]);
        for (const f of diffRaw.split('\0')) {
          if (f) files.add(f.replace(/\\/g, '/'));
        }
      }
      worktrees.push({ path: wtPath, branch, changedFiles: Array.from(files).sort() });
    }
  }

  const fileOwners = new Map<string, Set<string>>();
  for (const wt of worktrees) {
    for (const f of wt.changedFiles) {
      if (!fileOwners.has(f)) fileOwners.set(f, new Set());
      fileOwners.get(f)!.add(wt.branch);
    }
  }

  const overlappingFiles: Array<{ file: string; branches: string[] }> = [];
  for (const [file, branches] of fileOwners.entries()) {
    if (branches.size >= 2) {
      overlappingFiles.push({ file, branches: Array.from(branches).sort() });
    }
  }

  const lines: string[] = [
    `[Branch/Worktree Overlap Radar: ${worktrees.length} worktree(s), ${overlappingFiles.length} overlapping file(s)]`,
  ];
  for (const ov of overlappingFiles) {
    lines.push(`- ⚠ OVERLAP ${ov.file} touched by [${ov.branches.join(', ')}]`);
  }
  return { worktrees, overlappingFiles, compactText: lines.join('\n') };
}

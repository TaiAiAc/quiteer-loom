import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
type LockWorkspace = { paths: { projectRoot: string; rootDir: string } };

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
  incomplete: boolean;
  warnings: string[];
  worktrees: WorktreeSummary[];
  overlappingFiles: Array<{ file: string; branches: string[] }>;
  compactText: string;
}

const DEFAULT_LOCK_TTL_MS = 10 * 60 * 1000;

function locksFilePath(workspace: LockWorkspace): string {
  return path.join(workspace.paths.rootDir, 'locks.json');
}

function normalizeRelFile(projectRoot: string, rawFile: string): string {
  // POSIX filenames may contain literal backslashes and leading or trailing spaces.
  const file = process.platform === 'win32' ? rawFile.trim() : rawFile;
  if (!file) return '';
  const rel = path.relative(projectRoot, path.resolve(projectRoot, file));
  const key = rel === '..' || rel.startsWith('..' + path.sep) ? file : rel;
  return process.platform === 'win32' ? key.replace(/\\/g, '/') : key;
}

function readRawLocks(workspace: LockWorkspace): FileLeaseLock[] {
  const file = locksFilePath(workspace);
  if (!fs.existsSync(file)) return [];
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!Array.isArray(parsed) || !parsed.every(lock => lock && typeof lock.file === 'string'
    && typeof lock.sessionId === 'string' && Number.isFinite(lock.expiresAt))) {
    throw new Error('Invalid lock store: ' + file);
  }
  return parsed.filter(lock => lock.expiresAt > Date.now());
}

function writeRawLocks(workspace: LockWorkspace, locks: FileLeaseLock[]): void {
  const file = locksFilePath(workspace);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.' + randomUUID() + '.tmp';
  try {
    fs.writeFileSync(tmp, JSON.stringify(locks) + '\n', { flag: 'wx', mode: 0o600 });
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

export function listActiveFileLocks(workspace: LockWorkspace): FileLeaseLock[] {
  return readRawLocks(workspace);
}

export function checkFileLockConflicts(
  workspace: LockWorkspace,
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
  workspace: LockWorkspace,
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
  workspace: LockWorkspace,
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
  workspace: LockWorkspace,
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

const execGit = promisify(execFile);

/**
 * 多分支 / Worktree 重叠文件红灯扫描（纯只读 git 命令，零侵入宿主仓库）
 */
export async function scanBranchFileOverlaps(
  projectRoot: string, parsePorcelainV1Z: (status: string) => string[], signal?: AbortSignal,
): Promise<BranchOverlapReport> {
  async function gitOutput(cwd: string, args: string[]) {
    signal?.throwIfAborted();
    const result = await execGit('git', args, { cwd, signal, timeout: 4000, windowsHide: true });
    return result.stdout;
  }
  const rawWt = await gitOutput(projectRoot, ['worktree', 'list', '--porcelain', '-z']);
  const worktrees: WorktreeSummary[] = [];
  const warnings: string[] = [];
  const refs = new Set((await gitOutput(projectRoot, ['for-each-ref', '--format=%(refname)', 'refs/heads', 'refs/remotes/origin'])).trimEnd().split('\n'));
  let defaultRemote: string | undefined;
  try { defaultRemote = (await gitOutput(projectRoot, ['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD'])).trim(); }
  catch { signal?.throwIfAborted(); /* Local-only repositories may have no remote HEAD. */ }
  const localDefault = defaultRemote?.replace(/^refs\/remotes\/origin\//, 'refs/heads/');
  const base = [localDefault, defaultRemote, 'refs/heads/main', 'refs/heads/master'].find(ref => ref && refs.has(ref));
  if (!base) warnings.push('无法确定默认分支，已提交的分支变更未扫描。');
  for (const block of rawWt.split('\0\0')) {
    if (!block) continue;
    const fields = block.split('\0');
    if (fields.includes('bare')) continue;
    const wtPath = fields.find(field => field.startsWith('worktree '))?.slice(9);
    if (!wtPath) throw new Error('无法解析 Git 工作树目录。');
    const branchRef = fields.find(field => field.startsWith('branch '))?.slice(7);
    const branch = branchRef?.replace(/^refs\/heads\//, '') ?? 'detached';
    const files = new Set<string>();
    try {
      const status = await gitOutput(wtPath, ['status', '--porcelain=v1', '--untracked-files=all', '-z']);
      for (const file of parsePorcelainV1Z(status)) files.add(file);
      if (base && branchRef !== base) {
        const difference = await gitOutput(wtPath, ['diff', '--no-renames', '--name-only', '-z', base + '...HEAD', '--']);
        for (const file of difference.split('\0')) if (file) files.add(file);
      }
    } catch {
      signal?.throwIfAborted();
      warnings.push('工作树未能完整扫描：' + wtPath);
    }
    worktrees.push({ path: wtPath, branch, changedFiles: Array.from(files).sort() });
  }

  const branchCounts = new Map<string, number>();
  for (const wt of worktrees) branchCounts.set(wt.branch, (branchCounts.get(wt.branch) ?? 0) + 1);
  const fileOwners = new Map<string, Map<string, string>>();
  for (const wt of worktrees) {
    for (const f of wt.changedFiles) {
      if (!fileOwners.has(f)) fileOwners.set(f, new Map());
      const label = wt.branch === 'detached' || branchCounts.get(wt.branch)! > 1 ? wt.branch + ' (' + wt.path + ')' : wt.branch;
      fileOwners.get(f)!.set(wt.path, label);
    }
  }

  const overlappingFiles: Array<{ file: string; branches: string[] }> = [];
  for (const [file, branches] of fileOwners.entries()) {
    if (branches.size >= 2) {
      overlappingFiles.push({ file, branches: Array.from(branches.values()).sort() });
    }
  }

  const lines: string[] = [
    `[Branch/Worktree Overlap Radar: ${worktrees.length} worktree(s), ${overlappingFiles.length} overlapping file(s)]`,
  ];
  for (const ov of overlappingFiles) {
    lines.push(`- ⚠ OVERLAP ${ov.file} touched by [${ov.branches.join(', ')}]`);
  }
  lines.push(...warnings);
  return { worktrees, overlappingFiles, warnings, incomplete: warnings.length > 0, compactText: lines.join('\n') };
}

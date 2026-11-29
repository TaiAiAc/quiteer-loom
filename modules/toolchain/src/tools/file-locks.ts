import { execFileSync } from 'node:child_process';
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
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!Array.isArray(parsed)) return [];
    const now = Date.now();
    return (parsed as FileLeaseLock[]).filter((l) => l && l.file && Number(l.expiresAt) > now);
  } catch {
    return [];
  }
}

function writeRawLocks(workspace: ShadowWorkspace, locks: FileLeaseLock[]): void {
  workspace.ensureInitialized();
  fs.writeFileSync(locksFilePath(workspace), JSON.stringify(locks, null, 2) + '\n', 'utf8');
}

export function listActiveFileLocks(workspace: ShadowWorkspace): FileLeaseLock[] {
  const active = readRawLocks(workspace);
  writeRawLocks(workspace, active);
  return active;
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

export function releaseFileLocks(
  workspace: ShadowWorkspace,
  input: { file?: string; sessionId?: string; all?: boolean },
): FileLeaseLock[] {
  if (input.all) {
    writeRawLocks(workspace, []);
    return [];
  }
  const active = readRawLocks(workspace);
  const targetFile = input.file ? normalizeRelFile(workspace.paths.projectRoot, input.file) : null;
  const remaining = active.filter((l) => {
    if (targetFile && l.file === targetFile) return false;
    if (input.sessionId && l.sessionId === input.sessionId) return false;
    return true;
  });
  writeRawLocks(workspace, remaining);
  return remaining;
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

function safeGit(cwd: string, args: string[]): string {
  try {
    return execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 4000,
    }).trim();
  } catch {
    return '';
  }
}

/**
 * 多分支 / Worktree 重叠文件红灯扫描（纯只读 git 命令，零侵入宿主仓库）
 */
export function scanBranchFileOverlaps(projectRoot: string): BranchOverlapReport {
  const rawWt = safeGit(projectRoot, ['worktree', 'list', '--porcelain']);
  const worktrees: WorktreeSummary[] = [];

  if (rawWt) {
    const blocks = rawWt.split(/\n\n+/);
    for (const block of blocks) {
      const pathMatch = block.match(/^worktree\s+(.+)$/m);
      if (!pathMatch) continue;
      const wtPath = pathMatch[1].trim();
      const branchMatch = block.match(/^branch\s+refs\/heads\/(.+)$/m);
      const branch = branchMatch ? branchMatch[1].trim() : 'detached';
      const statusOut = safeGit(wtPath, ['status', '--porcelain']);
      const files = new Set<string>();
      for (const line of statusOut.split(/\r?\n/)) {
        if (line.length > 3) {
          const f = line.slice(3).trim().replace(/^"|"$/g, '');
          if (f) files.add(f);
        }
      }
      const baseBranch = safeGit(projectRoot, ['rev-parse', '--verify', 'main'])
        ? 'main'
        : safeGit(projectRoot, ['rev-parse', '--verify', 'master'])
          ? 'master'
          : '';
      if (baseBranch && branch !== baseBranch) {
        const diffOut = safeGit(wtPath, ['diff', '--name-only', `${baseBranch}...HEAD`]);
        for (const f of diffOut.split(/\r?\n/)) {
          if (f.trim()) files.add(f.trim());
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

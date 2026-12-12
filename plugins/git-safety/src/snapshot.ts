import { execFile } from 'node:child_process';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface SnapshotResult {
  refName: string;
  label: string;
  sha: string;
  compactText: string;
  fullSha: string;
  untrackedOmitted: boolean;
}

/**
 * 面向 Agent 的零污染 Git 安全快照工具：
 * 使用 `git stash create` + `git update-ref refs/quiteer-snapshots/...`，
 * 不污染 git log，也不改动 stash 列表。
 */
export async function createGitSafetySnapshot(
  projectRoot: string,
  rawLabel = 'agent-snapshot',
  signal?: AbortSignal,
): Promise<SnapshotResult> {
  const absRoot = path.resolve(projectRoot);
  const safeLabel =
    rawLabel.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 32) || 'agent-snapshot';

  const options = { signal, windowsHide: true, timeout: 15_000 };
  const stash = await execFileAsync('git', ['-C', absRoot, 'stash', 'create', safeLabel], options);
  let sha = stash.stdout.trim();

  const { stdout: untracked } = await execFileAsync('git', ['-C', absRoot, 'ls-files', '--others', '--exclude-standard', '--directory', '-z', '--', ':/'], options);
  if (!sha && untracked) throw new Error('只有未跟踪文件，未创建安全快照。请先单独备份这些文件。');
  if (!sha) {
    const { stdout } = await execFileAsync('git', ['-C', absRoot, 'rev-parse', 'HEAD'], options);
    sha = stdout.trim();
  }

  if (!sha) {
    throw new Error('Target directory is not a valid Git repository');
  }

  const ts = Math.floor(Date.now() / 1000);
  const refName = `refs/quiteer-snapshots/${ts}-${safeLabel}-${randomUUID()}`;
  await execFileAsync('git', ['-C', absRoot, 'update-ref', refName, sha, ''], options);

  const shortSha = sha.slice(0, 7);
  return {
    refName,
    label: safeLabel,
    sha: shortSha,
    fullSha: sha,
    untrackedOmitted: Boolean(untracked),
    compactText: `OK: snapshot '${safeLabel}' (${shortSha}) -> ${refName}` + (untracked ? '；未跟踪文件未包含在此快照中。' : ''),
  };
}

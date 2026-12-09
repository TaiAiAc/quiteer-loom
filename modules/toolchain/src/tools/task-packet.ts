import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import lockfile from 'proper-lockfile';
import { existingFeishuTasksDir, taskArchivePath } from '../../runtime/task-archive-paths.mjs';
import { projectContext, retainArchive } from '../../runtime/operation-history.mjs';
import type {
  AgentTaskPacket,
  TaskPacketKind,
  TaskPacketListItem,
} from '@shadow/protocol';
import type { ShadowWorkspace } from '../workspace/shadow-workspace.js';

export const DEFAULT_MAX_VERSIONS = 5;

export interface TaskVersionEntry {
  /** 素材拉取批次号（r1, r2, r3...），与业务迭代版本号分离 */
  version: number;
  releaseVersion?: string;
  createdAt: string;
  pinned: boolean;
  sizeBytes: number;
  assetCount: number;
  hasDesignDsl: boolean;
  note?: string;
}

export interface TaskArchiveIndex {
  taskId: string;
  sourcePlugin: string;
  title: string;
  kind: TaskPacketKind;
  releaseVersion?: string;
  currentVersion: number;
  maxVersions: number;
  versions: TaskVersionEntry[];
}

export interface VersionedTaskPacketListItem extends TaskPacketListItem {
  currentVersion: number;
  versionCount: number;
  totalSizeBytes: number;
  maxVersions: number;
}

export interface VersionedAgentTaskPacket extends AgentTaskPacket {
  tableSummary?: string;
  version: number;
  releaseVersion?: string;
  currentVersion: number;
  maxVersions: number;
  totalSizeBytes: number;
  versions: TaskVersionEntry[];
}

function tasksRootDir(workspace: ShadowWorkspace): string {
  return path.join(workspace.paths.rootDir, 'tasks');
}

function assetsPoolDir(workspace: ShadowWorkspace): string {
  return path.join(workspace.paths.rootDir, 'assets-pool');
}

function dirSizeBytes(dirPath: string): number {
  if (!fs.existsSync(dirPath)) return 0;
  let total = 0;
  for (const ent of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, ent.name);
    if (ent.isDirectory()) {
      total += dirSizeBytes(full);
    } else if (ent.isFile()) {
      try {
        total += fs.statSync(full).size;
      } catch {
        // ignore
      }
    }
  }
  return total;
}

function listAssetsInDir(versionDir: string): string[] {
  const assetsDir = path.join(versionDir, 'assets');
  if (!fs.existsSync(assetsDir)) return [];
  try {
    return fs
      .readdirSync(assetsDir)
      .filter((name) => !name.startsWith('.'))
      .sort()
      .map((name) => path.join(assetsDir, name));
  } catch {
    return [];
  }
}

/**
 * 将素材写入项目级 SHA-256 去重池，再通过硬链接挂载到指定版本的 assets/ 目录，
 * 避免同一截图在多个版本间重复占盘。
 */
export function storeDeduplicatedAsset(
  workspace: ShadowWorkspace,
  versionDir: string,
  filename: string,
  data: Buffer,
): string {
  const pool = assetsPoolDir(workspace);
  fs.mkdirSync(pool, { recursive: true });

  const ext = path.extname(filename) || '.bin';
  const hash = crypto.createHash('sha256').update(data).digest('hex').slice(0, 16);
  const poolFile = path.join(pool, `${hash}${ext}`);
  if (!fs.existsSync(poolFile)) {
    fs.writeFileSync(poolFile, data);
  }

  const assetsDir = path.join(versionDir, 'assets');
  fs.mkdirSync(assetsDir, { recursive: true });
  const target = path.join(assetsDir, path.basename(filename));
  try {
    if (fs.existsSync(target)) fs.rmSync(target, { force: true });
    fs.linkSync(poolFile, target);
  } catch {
    fs.copyFileSync(poolFile, target);
  }
  return target;
}

function readOrSynthesizeIndex(taskDir: string, fallbackId: string): TaskArchiveIndex | null {
  const indexPath = path.join(taskDir, 'index.json');
  if (fs.existsSync(indexPath)) {
    try {
      return JSON.parse(fs.readFileSync(indexPath, 'utf8')) as TaskArchiveIndex;
    } catch {
      return null; // A corrupt index must never be overwritten by a synthesized legacy index.
    }
  }

  // 兼容旧版扁平目录（直接包含 task.md）
  const flatMd = path.join(taskDir, 'task.md');
  if (!fs.existsSync(flatMd)) return null;

  const metaPath = path.join(taskDir, 'meta.json');
  let meta = {
    taskId: fallbackId,
    sourcePlugin: 'external-plugin',
    title: fallbackId,
    kind: 'bug' as TaskPacketKind,
    createdAt: new Date().toISOString(),
  };
  if (fs.existsSync(metaPath)) {
    try {
      meta = { ...meta, ...(JSON.parse(fs.readFileSync(metaPath, 'utf8')) as typeof meta) };
    } catch {
      // ignore
    }
  }

  return {
    taskId: meta.taskId,
    sourcePlugin: meta.sourcePlugin,
    title: meta.title,
    kind: meta.kind,
    currentVersion: 1,
    maxVersions: DEFAULT_MAX_VERSIONS,
    versions: [
      {
        version: 1,
        createdAt: meta.createdAt,
        pinned: false,
        sizeBytes: dirSizeBytes(taskDir),
        assetCount: listAssetsInDir(taskDir).length,
        hasDesignDsl: fs.existsSync(path.join(taskDir, 'design.compact.json')),
      },
    ],
  };
}

function writeIndex(taskDir: string, idx: TaskArchiveIndex): void {
  const index = path.join(taskDir, 'index.json');
  const staging = index + '.' + crypto.randomUUID() + '.tmp';
  try {
    fs.writeFileSync(staging, JSON.stringify(idx, null, 2) + '\n', 'utf8');
    fs.renameSync(staging, index);
  } finally {
    fs.rmSync(staging, { force: true });
  }
}

function resolveVersionDir(taskDir: string, version: number): string {
  const rDir = path.join(taskDir, `r${version}`);
  if (fs.existsSync(rDir)) return rDir;
  const vDir = path.join(taskDir, `v${version}`);
  if (fs.existsSync(vDir)) return vDir;
  return version === 1 && fs.existsSync(path.join(taskDir, 'task.md')) ? taskDir : rDir;
}

/**
 * 列出项目影子目录下所有按版本归档的 Agent 任务包
 */
export function listTaskPackets(workspace: ShadowWorkspace): VersionedTaskPacketListItem[] {
  const root = workspace.paths.rootDir;
  const ids = new Set<string>();
  for (const directory of [tasksRootDir(workspace), existingFeishuTasksDir(root)]) {
    if (!directory || !fs.existsSync(directory)) continue;
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      if (entry.isDirectory()) ids.add(entry.name);
    }
  }

  const items: VersionedTaskPacketListItem[] = [];
  for (const id of ids) {
    const taskDir = taskArchivePath(root, id);
    const idx = readOrSynthesizeIndex(taskDir, id);
    if (!idx || idx.versions.length === 0) continue;

    const latestDir = resolveVersionDir(taskDir, idx.currentVersion);
    const mdPath = path.join(latestDir, 'task.md');
    const mdText = fs.existsSync(mdPath) ? fs.readFileSync(mdPath, 'utf8') : '';
    const latestEntry =
      idx.versions.find((v) => v.version === idx.currentVersion) ?? idx.versions[0];
    const totalSizeBytes = idx.versions.reduce((sum, v) => sum + v.sizeBytes, 0);

    items.push({
      taskId: idx.taskId,
      sourcePlugin: idx.sourcePlugin,
      title: idx.title,
      kind: idx.kind,
      assetCount: latestEntry?.assetCount ?? 0,
      hasDesignDsl: latestEntry?.hasDesignDsl ?? false,
      estimatedTokens: Math.max(1, Math.round(mdText.length / 4)),
      createdAt: latestEntry?.createdAt ?? new Date().toISOString(),
      currentVersion: idx.currentVersion,
      versionCount: idx.versions.length,
      totalSizeBytes,
      maxVersions: idx.maxVersions || DEFAULT_MAX_VERSIONS,
    });
  }

  return items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function currentTaskVersion(workspace: ShadowWorkspace, taskId: string): number {
  const id = path.basename(taskId);
  return readOrSynthesizeIndex(taskArchivePath(workspace.paths.rootDir, id), id)?.currentVersion ?? 0;
}

/**
 * 读取指定版本（默认最新版本）的 Agent 任务包
 */
export function getTaskPacket(
  workspace: ShadowWorkspace,
  taskId: string,
  version?: number,
): VersionedAgentTaskPacket | null {
  const safeId = path.basename(taskId);
  const taskDir = taskArchivePath(workspace.paths.rootDir, safeId);
  const idx = readOrSynthesizeIndex(taskDir, safeId);
  if (!idx || idx.versions.length === 0) return null;

  const targetVersion = version ?? idx.currentVersion;
  if (!idx.versions.some(v => v.version === targetVersion)) return null;
  const vDir = resolveVersionDir(taskDir, targetVersion);
  const mdPath = path.join(vDir, 'task.md');
  if (!fs.existsSync(mdPath)) return null;

  const mdBody = fs.readFileSync(mdPath, 'utf8').trim();
  const summaryFile = path.join(vDir, 'summary.txt');
  const assets = listAssetsInDir(vDir);
  const dslPath = path.join(vDir, 'design.compact.json');
  const hasDsl = fs.existsSync(dslPath);
  const entry = idx.versions.find((v) => v.version === targetVersion) ?? idx.versions[0];
  const totalSizeBytes = idx.versions.reduce((sum, v) => sum + v.sizeBytes, 0);

  const footer: string[] = [];
  if (assets.length > 0) {
    footer.push(`Local Assets (no auth required):\n${assets.map((a) => `- ${a}`).join('\n')}`);
  }
  if (hasDsl) {
    footer.push(`Compact Design DSL: ${dslPath}`);
  }

  const relLabel = entry?.releaseVersion ?? idx.releaseVersion ?? 'unassigned';
  const headerLine = `[业务迭代 ${relLabel} · 拉取批次 r${targetVersion} / 共 ${idx.versions.length} 次]`;
  const compactText =
    footer.length > 0 ? `${headerLine}\n${mdBody}\n\n${footer.join('\n')}` : `${headerLine}\n${mdBody}`;

  return {
    taskId: idx.taskId,
    sourcePlugin: idx.sourcePlugin,
    title: idx.title,
    kind: idx.kind,
    summaryMdPath: mdPath,
    tableSummary: fs.existsSync(summaryFile) ? fs.readFileSync(summaryFile, 'utf8') : undefined,
    designDslPath: hasDsl ? dslPath : undefined,
    assets,
    createdAt: entry?.createdAt ?? new Date().toISOString(),
    estimatedTokens: Math.max(1, Math.round(compactText.length / 4)),
    compactText,
    version: targetVersion,
    releaseVersion: relLabel,
    currentVersion: idx.currentVersion,
    maxVersions: idx.maxVersions || DEFAULT_MAX_VERSIONS,
    totalSizeBytes,
    versions: [...idx.versions].sort((a, b) => b.version - a.version),
  };
}

/**
 * 版本管理操作：pin / unpin / delete / prune（按 maxVersions 滚动清理未固定旧版本）
 */
export function manageTaskVersion(
  workspace: ShadowWorkspace,
  params: {
    taskId: string;
    action: 'pin' | 'unpin' | 'delete' | 'prune';
    version?: number;
    maxVersions?: number;
  },
): { ok: boolean; removedVersions: number[]; freedBytes: number; remainingCount: number } {
  const safeId = path.basename(params.taskId);
  const taskDir = taskArchivePath(workspace.paths.rootDir, safeId);
  if (!safeId || safeId === '..' || safeId === '.' || !fs.existsSync(taskDir)) throw new Error('找不到这个任务包。');
  const unlock = lockfile.lockSync(taskDir, { stale: 120_000 });
  try {
    const idx = readOrSynthesizeIndex(taskDir, safeId);
    if (!idx) {
      throw new Error(`Task archive not found: ${safeId}`);
    }

    if (params.maxVersions && params.maxVersions >= 1 && params.maxVersions <= 20) {
      idx.maxVersions = params.maxVersions;
    }

    const removedVersions: number[] = [];
    const originalVersions = [...idx.versions];
    let freedBytes = 0;
    if (params.action !== 'prune' && !idx.versions.some(v => v.version === params.version)) {
      throw new Error('这个版本已不存在，请刷新任务包。');
    }

    if ((params.action === 'pin' || params.action === 'unpin') && params.version) {
      for (const v of idx.versions) {
        if (v.version === params.version) {
          v.pinned = params.action === 'pin';
        }
      }
    } else if (params.action === 'delete' && params.version) {
      idx.versions = idx.versions.filter((v) => v.version !== params.version);
      removedVersions.push(params.version);
    } else if (params.action === 'prune') {
      const cap = idx.maxVersions || DEFAULT_MAX_VERSIONS;
      const sortedDesc = [...idx.versions].sort((a, b) => b.version - a.version);
      let unpinnedKept = 0;
      const kept: TaskVersionEntry[] = [];

      for (const v of sortedDesc) {
        if (v.pinned || v.version === idx.currentVersion) {
          kept.push(v);
          continue;
        }
        if (unpinnedKept < Math.max(0, cap - 1)) {
          unpinnedKept += 1;
          kept.push(v);
        } else {
          removedVersions.push(v.version);
        }
      }
      idx.versions = kept;
    }

    if (idx.versions.length > 0 && !idx.versions.some((v) => v.version === idx.currentVersion)) {
      idx.currentVersion = Math.max(...idx.versions.map((v) => v.version));
    }

    for (const version of originalVersions.filter(item => removedVersions.includes(item.version))) {
      retainArchive(projectContext(workspace.paths.projectRoot, path.dirname(workspace.paths.rootDir)), safeId, version);
    }
    writeIndex(taskDir, idx);
    for (const version of removedVersions) {
      const dir = resolveVersionDir(taskDir, version);
      // A legacy first revision shares its directory with the index and later revisions.
      const paths = dir === taskDir
        ? ['task.md', 'meta.json', 'design.compact.json', 'assets', 'rows.json', 'summary.txt'].map(name => path.join(dir, name))
        : [dir];
      for (const file of paths) {
        const stat = fs.statSync(file, { throwIfNoEntry: false });
        if (stat) freedBytes += stat.isDirectory() ? dirSizeBytes(file) : stat.size;
        fs.rmSync(file, { recursive: true, force: true });
      }
    }
    return {
      ok: true,
      removedVersions,
      freedBytes,
      remainingCount: idx.versions.length,
    };
  } finally {
    unlock();
  }
}

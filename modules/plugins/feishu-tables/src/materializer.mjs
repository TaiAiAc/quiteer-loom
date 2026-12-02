import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { stableContent, summarizeRows } from './table-summary.mjs';
import { projectContext, retainArchive } from '../../../toolchain/runtime/operation-history.mjs';

const DEFAULT_MAX_VERSIONS = 5;

export function resolveShadowProjectDir(projectRoot, cacheBaseDir) {
  const abs = path.resolve(projectRoot);
  let canonical = abs;
  try {
    canonical = fs.realpathSync(abs);
  } catch {
    // ignore
  }
  const hash = crypto.createHash('sha256').update(canonical).digest('hex').slice(0, 16);
  const base =
    cacheBaseDir ||
    process.env.SHADOW_TOOLCHAIN_CACHE_DIR ||
    (process.env.XDG_CACHE_HOME
      ? path.join(process.env.XDG_CACHE_HOME, 'shadow-toolchain')
      : path.join(os.homedir(), '.cache', 'shadow-toolchain'));
  return path.join(base, hash);
}

function storeDeduplicatedBuffer(projectShadowDir, versionDir, filename, buffer) {
  const poolDir = path.join(projectShadowDir, 'assets-pool');
  fs.mkdirSync(poolDir, { recursive: true });
  const ext = path.extname(filename) || '.png';
  const hash = crypto.createHash('sha256').update(buffer).digest('hex').slice(0, 16);
  const poolPath = path.join(poolDir, `${hash}${ext}`);
  if (!fs.existsSync(poolPath)) {
    fs.writeFileSync(poolPath, buffer);
  }

  const assetsDir = path.join(versionDir, 'assets');
  fs.mkdirSync(assetsDir, { recursive: true });
  const basename = path.basename(filename).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/g, '') || 'attachment';
  let dest = path.join(assetsDir, basename);
  if (fs.existsSync(dest)) dest = path.join(assetsDir, hash + '-' + basename);
  try {
    if (!fs.existsSync(dest)) fs.linkSync(poolPath, dest);
  } catch {
    fs.copyFileSync(poolPath, dest);
  }
  return dest;
}

function dirSize(dirPath) {
  if (!fs.existsSync(dirPath)) return 0;
  let total = 0;
  for (const ent of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, ent.name);
    total += ent.isDirectory() ? dirSize(full) : fs.statSync(full).size;
  }
  return total;
}

// Coordinate with the daemon's proper-lockfile lock on this same directory.
function lockArchive(taskDir) {
  const lock = taskDir + '.lock';
  try {
    fs.mkdirSync(lock);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const stat = fs.statSync(lock, { throwIfNoEntry: false });
    if (stat && Date.now() - stat.mtimeMs < 120_000) {
      throw new Error('该表的版本正在保存，请稍后重新拉取。');
    }
    if (stat) fs.rmdirSync(lock);
    fs.mkdirSync(lock);
  }
  return () => fs.rmdirSync(lock);
}

/**
 * 将飞书表格记录汇总为极简结构化 Markdown，并按版本写入 Quiteer Loom 影子任务包存档（自动去重与滚动清理旧版）
 */
export function materializeTableArchive({
  projectRoot,
  cacheBaseDir,
  taskId,
  title,
  releaseVersion = 'unassigned',
  sourceUrl,
  rows,
  columns = [],
  recordKeys = [],
  sourceKey,
  kind,
  attachments = [],
  maxVersions,
}) {
  const shadowDir = resolveShadowProjectDir(projectRoot, cacheBaseDir);
  const safeId = taskId.replace(/[^a-zA-Z0-9_-]/g, '-');
  if (!safeId) throw new Error('请指定任务包名称。');
  const taskDir = path.join(shadowDir, 'tasks', safeId);
  fs.mkdirSync(taskDir, { recursive: true });
  const staging = fs.mkdtempSync(path.join(taskDir, '.pull-'));
  let unlock;
  try {
    for (const att of attachments) {
      storeDeduplicatedBuffer(shadowDir, staging, att.filename, att.buffer);
    }
    unlock = lockArchive(taskDir);
    const indexPath = path.join(taskDir, 'index.json');
    let index = {
      taskId: safeId,
      sourcePlugin: 'quiteer-plugin-feishu-tables',
      title: title || safeId,
      kind: 'requirement',
      releaseVersion,
      currentPullRev: 0,
      currentVersion: 0,
      maxVersions: DEFAULT_MAX_VERSIONS,
      versions: [],
    };
    if (fs.existsSync(indexPath)) {
      index = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
      if (!Array.isArray(index.versions)) throw new Error('版本索引损坏，请检查影子任务包。');
    } else if (fs.existsSync(path.join(taskDir, 'task.md'))) {
      const legacy = fs.statSync(path.join(taskDir, 'task.md'));
      const assetsDir = path.join(taskDir, 'assets');
      index.currentVersion = 1;
      index.versions.push({
        version: 1, pinned: false, sizeBytes: legacy.size + dirSize(assetsDir), createdAt: legacy.mtime.toISOString(),
        assetCount: fs.existsSync(assetsDir) ? fs.readdirSync(assetsDir).length : 0,
        hasDesignDsl: fs.existsSync(path.join(taskDir, 'design.compact.json')),
      });
    }

    const retention = Math.max(1, maxVersions || index.maxVersions || DEFAULT_MAX_VERSIONS);
    let nextVersion = Math.max(index.currentPullRev || 0, index.currentVersion || 0, ...index.versions.map(v => v.version)) + 1;
    // A process may have exited after publishing a directory but before updating its index.
    while (fs.existsSync(path.join(taskDir, `r${nextVersion}`)) || fs.existsSync(path.join(taskDir, `v${nextVersion}`))) nextVersion++;
    const versionDir = path.join(taskDir, `r${nextVersion}`);
    const previousFile = path.join(taskDir, `r${index.currentVersion}`, 'rows.json');
    const previous = fs.existsSync(previousFile) ? JSON.parse(fs.readFileSync(previousFile, 'utf8')) : null;
    const snapshots = rows.map((row, i) => ({ id: recordKeys[i], content: stableContent(row) }));
    const summary = summarizeRows(rows, columns, snapshots, kind === 'bitable' && previous?.sourceKey === sourceKey ? previous?.rows : null);

    const mdLines = [
      `# ${title || safeId} [业务迭代 ${releaseVersion} · 拉取批次 r${nextVersion}]`,
      `- 来源：${sourceUrl}`,
      `- 记录总数：${rows.length} 条 · 已归档附件：${attachments.length} 个`,
      '',
      '## 本版摘要',
      summary,
      '',
      '## 汇总条目',
    ];

    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i];
      const summaryPairs = Object.entries(row)
        .filter(([, val]) => val !== null && val !== undefined && String(val).trim() !== '')
        .map(([k, val]) => `${k}: ${String(val).replace(/\s+/g, ' ').trim()}`);
      mdLines.push(`${i + 1}. ${summaryPairs.join(' | ')}`);
    }

    fs.writeFileSync(path.join(staging, 'task.md'), mdLines.join('\n') + '\n', 'utf8');
    fs.writeFileSync(path.join(staging, 'summary.txt'), summary, 'utf8');
    fs.writeFileSync(path.join(staging, 'rows.json'), JSON.stringify({
      sourceKey, rows: snapshots,
    }), 'utf8');
    fs.renameSync(staging, versionDir);

    const now = new Date().toISOString();
    index.title = title || index.title;
    index.releaseVersion = releaseVersion || index.releaseVersion;
    index.currentPullRev = nextVersion;
    index.currentVersion = nextVersion;
    index.maxVersions = retention;
    index.versions.push({
      releaseVersion,
      pullRev: nextVersion,
      version: nextVersion,
      createdAt: now,
      pinned: false,
      sizeBytes: dirSize(versionDir),
      assetCount: attachments.length,
      hasDesignDsl: false,
    });

    // 自动滚动清理超出 maxVersions 的未固定旧版
    const sortedDesc = [...index.versions].sort((a, b) => b.version - a.version);
    let unpinnedKept = 0;
    const kept = [];
    for (const v of sortedDesc) {
      if (v.pinned || v.version === nextVersion) {
        kept.push(v);
        continue;
      }
      if (unpinnedKept < Math.max(0, retention - 1)) {
        unpinnedKept += 1;
        kept.push(v);
      }
    }
    const removed = index.versions.filter(v => !kept.includes(v));
    index.versions = kept;
    const indexTmp = path.join(taskDir, '.index-' + crypto.randomUUID());
    try {
      for (const v of removed) retainArchive(projectContext(projectRoot, cacheBaseDir), safeId, v);
      fs.writeFileSync(indexTmp, JSON.stringify(index, null, 2) + '\n', 'utf8');
      fs.renameSync(indexTmp, indexPath);
    } catch (error) {
      fs.rmSync(versionDir, { recursive: true, force: true });
      throw error;
    } finally {
      fs.rmSync(indexTmp, { force: true });
    }
    for (const v of removed) {
      if (v.version === 1 && !fs.existsSync(path.join(taskDir, 'r1')) && !fs.existsSync(path.join(taskDir, 'v1'))) {
        for (const name of ['task.md', 'meta.json', 'design.compact.json', 'assets', 'rows.json', 'summary.txt']) {
          fs.rmSync(path.join(taskDir, name), { recursive: true, force: true });
        }
      }
      fs.rmSync(path.join(taskDir, `r${v.version}`), { recursive: true, force: true });
      fs.rmSync(path.join(taskDir, `v${v.version}`), { recursive: true, force: true });
    }
    return {
      taskId: safeId,
      releaseVersion,
      pullRev: nextVersion,
      version: nextVersion,
      versionDir,
      assetCount: attachments.length,
      retainedVersions: kept.length,
    };
  } finally {
    unlock?.();
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

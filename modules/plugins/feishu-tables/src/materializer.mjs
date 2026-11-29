import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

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
  const dest = path.join(assetsDir, path.basename(filename));
  try {
    if (fs.existsSync(dest)) fs.rmSync(dest, { force: true });
    fs.linkSync(poolPath, dest);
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
  attachments = [],
  maxVersions = DEFAULT_MAX_VERSIONS,
}) {
  const shadowDir = resolveShadowProjectDir(projectRoot, cacheBaseDir);
  const safeId = taskId.replace(/[^a-zA-Z0-9_-]/g, '-');
  const taskDir = path.join(shadowDir, 'tasks', safeId);
  fs.mkdirSync(taskDir, { recursive: true });

  const indexPath = path.join(taskDir, 'index.json');
  let index = {
    taskId: safeId,
    sourcePlugin: 'quiteer-plugin-feishu-tables',
    title: title || safeId,
    kind: 'requirement',
    releaseVersion,
    currentPullRev: 0,
    currentVersion: 0,
    maxVersions,
    versions: [],
  };
  if (fs.existsSync(indexPath)) {
    try {
      index = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
    } catch {
      // reset malformed index
    }
  }

  const nextVersion = (index.currentPullRev || index.currentVersion || 0) + 1;
  const versionDir = path.join(taskDir, `r${nextVersion}`);
  fs.mkdirSync(versionDir, { recursive: true });

  const savedAssets = [];
  for (const att of attachments) {
    const saved = storeDeduplicatedBuffer(shadowDir, versionDir, att.filename, att.buffer);
    savedAssets.push({ filename: att.filename, rowRef: att.rowRef, path: saved });
  }

  const mdLines = [
    `# ${title || safeId} [业务迭代 ${releaseVersion} · 拉取批次 r${nextVersion}]`,
    `- 来源：${sourceUrl}`,
    `- 记录总数：${rows.length} 条 · 本地去重截图：${savedAssets.length} 张`,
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

  fs.writeFileSync(path.join(versionDir, 'task.md'), mdLines.join('\n') + '\n', 'utf8');

  const now = new Date().toISOString();
  index.title = title || index.title;
  index.releaseVersion = releaseVersion || index.releaseVersion;
  index.currentPullRev = nextVersion;
  index.currentVersion = nextVersion;
  index.maxVersions = maxVersions;
  index.versions.push({
    releaseVersion,
    pullRev: nextVersion,
    version: nextVersion,
    pullRev: nextVersion,
    releaseVersion,
    createdAt: now,
    pinned: false,
    sizeBytes: dirSize(versionDir),
    assetCount: savedAssets.length,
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
    if (unpinnedKept < Math.max(0, maxVersions - 1)) {
      unpinnedKept += 1;
      kept.push(v);
    } else {
      fs.rmSync(path.join(taskDir, `r${v.version}`), { recursive: true, force: true });
      fs.rmSync(path.join(taskDir, `v${v.version}`), { recursive: true, force: true });
    }
  }
  index.versions = kept;

  fs.writeFileSync(indexPath, JSON.stringify(index, null, 2) + '\n', 'utf8');
  return {
    taskId: safeId,
    releaseVersion,
    pullRev: nextVersion,
    version: nextVersion,
    versionDir,
    assetCount: savedAssets.length,
    retainedVersions: kept.length,
  };
}

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { stableContent, summarizeDocument, summarizeRows } from './table-summary.mjs';
import { projectContext, retainArchive } from '../../../toolchain/runtime/operation-history.mjs';

import { ensureFeishuCache, feishuCacheDir, feishuTasksDir, plainDirectory, shadowProjectDir } from './paths.mjs';

const DEFAULT_MAX_VERSIONS = 5;

export function resolveShadowProjectDir(projectRoot, cacheBaseDir) {
  const ctx = projectContext(projectRoot, cacheBaseDir);
  return shadowProjectDir(ctx.project, ctx.cache);
}

export function resolvePluginCache(projectRoot, cacheBaseDir) {
  const ctx = projectContext(projectRoot, cacheBaseDir);
  return ensureFeishuCache(ctx.project, shadowProjectDir(ctx.project, ctx.cache));
}

function linkPoolAsset(poolPath, versionDir, filename, hashPrefix) {
  const assetsDir = path.join(versionDir, 'assets');
  fs.mkdirSync(assetsDir, { recursive: true });
  const basename = path.basename(filename).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/g, '') || 'attachment';
  let dest = path.join(assetsDir, basename);
  if (fs.existsSync(dest)) dest = path.join(assetsDir, hashPrefix + '-' + basename);
  for (let suffix = 2; fs.existsSync(dest); suffix++) {
    dest = path.join(assetsDir, hashPrefix + '-' + suffix + '-' + basename);
  }
  try {
    fs.linkSync(poolPath, dest);
  } catch {
    fs.copyFileSync(poolPath, dest);
  }
  return dest;
}

// Independent token entries let parallel pulls publish cache hits without losing
// another process's mappings. Publish each entry only after its asset exists.
function tokenEntry(poolDir, fileToken) {
  const key = crypto.createHash('sha256').update(fileToken).digest('hex');
  return path.join(poolDir, 'tokens', key);
}

function saveTokenEntry(poolDir, fileToken, poolFileName) {
  const entry = tokenEntry(poolDir, fileToken);
  plainDirectory(path.dirname(entry));
  fs.mkdirSync(path.dirname(entry), { recursive: true });
  const tmp = entry + '.' + crypto.randomUUID();
  try {
    fs.writeFileSync(tmp, poolFileName);
    fs.renameSync(tmp, entry);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

/**
 * 按 file_token 查询本地去重附件池中是否已缓存该附件，命中则可直接硬链接复用而跳过网络下载
 */
export function resolveCachedPoolAsset(projectRoot, fileToken, cacheBaseDir) {
  if (!fileToken) return null;
  const root = resolveShadowProjectDir(projectRoot, cacheBaseDir);
  return cachedAsset(path.join(feishuCacheDir(root), 'assets-pool'), fileToken);
}

function cachedAsset(poolDir, fileToken) {
  try {
    if (!plainDirectory(poolDir) || !plainDirectory(path.join(poolDir, 'tokens'))) return null;
    const entry = tokenEntry(poolDir, fileToken);
    if (!fs.lstatSync(entry, { throwIfNoEntry: false })?.isFile()) return null;
    const name = fs.readFileSync(entry, 'utf8');
    if (!name || name !== path.basename(name)) return null;
    const asset = path.join(poolDir, name);
    return fs.lstatSync(asset, { throwIfNoEntry: false })?.isFile() ? asset : null;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

/**
 * 汇总待拉取附件：命中本地 file_token 缓存的直接跳过下载；未命中的按 fileToken 去重后并发下载
 */
export async function collectAttachmentsWithCache(
  pendingAttachments,
  { projectRoot, cacheBaseDir, downloader, concurrency = 6 },
) {
  if (!pendingAttachments.length) return [];
  const poolDir = path.join(resolvePluginCache(projectRoot, cacheBaseDir), 'assets-pool');
  const legacyPool = path.join(resolveShadowProjectDir(projectRoot, cacheBaseDir), 'assets-pool');
  const results = [];
  const uniquePending = new Map();

  for (const [index, att] of pendingAttachments.entries()) {
    const key = att.fileToken || index;
    if (!uniquePending.has(key)) {
      uniquePending.set(key, { primary: att, copies: [index] });
    } else {
      uniquePending.get(key).copies.push(index);
    }
  }

  const queue = Array.from(uniquePending.values());
  const workerCount = Math.min(Math.max(1, concurrency), queue.length);
  let cursor = 0;
  const failures = [];

  async function worker() {
    while (cursor < queue.length) {
      const idx = cursor++;
      const { primary, copies } = queue[idx];
      let poolPath = primary.fileToken && cachedAsset(poolDir, primary.fileToken);
      if (!poolPath) {
        let buffer;
        try {
          const legacy = primary.fileToken && cachedAsset(legacyPool, primary.fileToken);
          buffer = legacy ? fs.readFileSync(legacy) : await downloader(primary);
          poolPath = storePoolBuffer(poolDir, primary.filename, buffer);
          if (primary.fileToken) saveTokenEntry(poolDir, primary.fileToken, path.basename(poolPath));
        } catch (error) {
          failures[idx] = error;
          continue;
        }
      }
      for (const index of copies) results[index] = { ...pendingAttachments[index], poolPath };
    }
  }

  if (workerCount > 0) {
    await Promise.all(Array.from({ length: workerCount }, () => worker()));
  }
  if (failures.length) throw new Error(`飞书附件拉取不完整（${failures.filter(Boolean).length} 个失败）。`,
    { cause: failures.find(Boolean) });
  return results;
}

function storePoolBuffer(poolDir, filename, buffer) {
  plainDirectory(poolDir);
  fs.mkdirSync(poolDir, { recursive: true });
  const ext = path.extname(filename) || '.png';
  const hash = crypto.createHash('sha256').update(buffer).digest('hex').slice(0, 16);
  const poolFileName = `${hash}${ext}`;
  const poolPath = path.join(poolDir, poolFileName);
  const existing = fs.lstatSync(poolPath, { throwIfNoEntry: false });
  if (existing && !existing.isFile()) throw new Error('飞书附件缓存路径无效。');
  if (!existing) {
    const tmp = path.join(poolDir, `.asset-${crypto.randomUUID()}.tmp`);
    try {
      fs.writeFileSync(tmp, buffer);
      fs.renameSync(tmp, poolPath);
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  }

  return poolPath;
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
  rows = [],
  columns = [],
  recordKeys = [],
  sourceKey,
  kind,
  content = '',
  children = [],
  attachments = [],
  maxVersions,
}) {
  const shadowDir = resolveShadowProjectDir(projectRoot, cacheBaseDir);
  const safeId = taskId.replace(/[^a-zA-Z0-9_-]/g, '-');
  if (!safeId) throw new Error('请指定任务包名称。');
  const cache = resolvePluginCache(projectRoot, cacheBaseDir);
  const taskDir = path.join(feishuTasksDir(shadowDir), safeId);
  const legacy = path.join(shadowDir, 'tasks', safeId);
  plainDirectory(path.dirname(taskDir));
  fs.mkdirSync(path.dirname(taskDir), { recursive: true });
  const unlock = lockArchive(taskDir);
  let staging;
  try {
    const hasTask = plainDirectory(taskDir);
    if (!hasTask && plainDirectory(path.dirname(legacy)) && plainDirectory(legacy)) {
      const unlockLegacy = lockArchive(legacy);
      try {
        const legacyIndex = path.join(legacy, 'index.json');
        if (fs.existsSync(legacyIndex) && JSON.parse(fs.readFileSync(legacyIndex, 'utf8')).sourcePlugin !== 'quiteer-plugin-feishu-tables') {
          throw new Error('任务包编号已被其他来源使用。');
        }
        if (fs.readdirSync(legacy, { recursive: true, withFileTypes: true })
          .some(entry => !entry.isFile() && !entry.isDirectory())) throw new Error('旧任务包包含链接或特殊文件。');
        fs.renameSync(legacy, taskDir);
      } finally { unlockLegacy(); }
    }
    fs.mkdirSync(taskDir, { recursive: true });
    staging = fs.mkdtempSync(path.join(taskDir, '.pull-'));
    const poolDir = path.join(cache, 'assets-pool');
    for (const att of attachments) {
      const poolPath = att.poolPath || storePoolBuffer(poolDir, att.filename, att.buffer);
      if (!att.poolPath && att.fileToken) saveTokenEntry(poolDir, att.fileToken, path.basename(poolPath));
      linkPoolAsset(poolPath, staging, att.filename, path.parse(poolPath).name);
    }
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
    const isDoc = kind === 'docx' || kind === 'doc';
    const snapshots = isDoc ? [] : rows.map((row, i) => ({ id: recordKeys[i], content: stableContent(row) }));
    let summary;
    let mdLines;
    if (isDoc) {
      const docText = String(content || '');
      const prevContent = previous?.sourceKey === sourceKey && typeof previous?.content === 'string' ? previous.content : null;
      summary = summarizeDocument(docText, children, attachments, prevContent);
      mdLines = [
        `# ${title || safeId} [业务迭代 ${releaseVersion} · 拉取批次 r${nextVersion}]`,
        `- 类型：飞书知识库文档 (${kind})`,
        `- 来源：${sourceUrl}`,
        `- 正文字数：${docText.length} 字 · 已归档附件：${attachments.length} 个${children.length ? ` · 子页面：${children.length} 个` : ''}`,
        '',
        '## 本版摘要',
        summary,
        '',
        '## 文档正文',
        docText || '（文档暂无正文内容）',
      ];
      if (children.length) {
        mdLines.push('', '## 子页面目录');
        children.forEach((child, i) => {
          mdLines.push(`${i + 1}. [${child.title || child.nodeToken}](${child.url}) (${child.objType || 'docx'})`);
        });
      }
    } else {
      summary = summarizeRows(rows, columns, snapshots, kind === 'bitable' && previous?.sourceKey === sourceKey ? previous?.rows : null);
      mdLines = [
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
    }

    fs.writeFileSync(path.join(staging, 'task.md'), mdLines.join('\n') + '\n', 'utf8');
    fs.writeFileSync(path.join(staging, 'summary.txt'), summary, 'utf8');
    fs.writeFileSync(path.join(staging, 'rows.json'), JSON.stringify(isDoc
      ? { sourceKey, kind, content: String(content || '') }
      : { sourceKey, rows: snapshots }), 'utf8');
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
    try { if (staging) fs.rmSync(staging, { recursive: true, force: true }); }
    finally { unlock(); }
  }
}

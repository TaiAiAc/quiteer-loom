import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { isDeepStrictEqual } from 'node:util';
import lockfile from 'proper-lockfile';
import { feishuCacheDir, feishuTasksDir, taskArchivePath } from './task-archive-paths.mjs';

const config = () => path.join(os.homedir(), '.config', 'quiteer-loom');
const defaultCache = () => process.env.SHADOW_TOOLCHAIN_CACHE_DIR || path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'), 'shadow-toolchain');
const ids = /^[a-zA-Z0-9-]{1,100}$/;
const callers = new AsyncLocalStorage();
export const currentHistoryCaller = () => callers.getStore() || process.env.QUITEER_HISTORY_CALLER || 'cli';
export const asHistoryCaller = (caller, run) => callers.run(caller || 'cli', run);
const hash = value => createHash('sha256').update(value).digest('hex');
export function projectContext(project = '', cache = defaultCache()) {
  const root = project ? path.resolve(project) : '';
  return { project: root && fs.existsSync(root) ? fs.realpathSync(root) : root, cache: path.resolve(cache) };
}
export function historyDirectory(ctx) {
  // Explicit test / alternate caches have their own journal.
  return ctx.cache !== path.resolve(defaultCache()) ? path.join(ctx.cache, 'operation-history') : path.join(config(), 'operation-history');
}
function filename(ctx, id) {
  if (!ids.test(id)) throw new Error('操作编号无效。');
  return path.join(historyDirectory(ctx), id + '.json');
}
function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (err) {
    if (err.code === 'ENOENT') return fallback;
    throw new Error('无法读取本地数据，请检查文件内容和读取权限。', { cause: err });
  }
}
export function atomicJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = path.join(path.dirname(file), '.' + randomUUID() + '.tmp');
  try {
    if (fs.existsSync(file)) fs.accessSync(file, fs.constants.W_OK);
    const fd = fs.openSync(temp, 'wx', 0o600);
    try { fs.writeFileSync(fd, JSON.stringify(data) + '\n'); fs.fsyncSync(fd); }
    finally { fs.closeSync(fd); }
    fs.renameSync(temp, file);
  } finally { fs.rmSync(temp, { force: true }); }
}
function start(ctx, action, target) {
  const entry = { id: randomUUID(), project: ctx.project, action, target: String(target || '').slice(0, 180),
    caller: currentHistoryCaller(), at: Date.now(), pid: process.pid, status: 'pending' };
  atomicJson(filename(ctx, entry.id), entry);
  return entry;
}
function finish(ctx, entry, status) {
  entry.status = status;
  entry.finished = Date.now();
  atomicJson(filename(ctx, entry.id), entry);
}
export function beginOperation(ctx, action, target, parent) {
  const entry = start(ctx, action, target);
  entry.parent = parent;
  return {
    checkpoint(remote) { entry.remote = remote; atomicJson(filename(ctx, entry.id), entry); },
    finish(status) { finish(ctx, entry, status); },
  };
}
export async function traceOperation(ctx, action, target, run, parent) {
  const operation = beginOperation(ctx, action, target, parent);
  let result;
  try { result = await run(operation.checkpoint); }
  catch (error) { operation.finish('failed'); throw error; }
  operation.finish('success');
  return result;
}
function dataFile(ctx, kind) {
  if (kind === 'workspaces' || kind === 'preferences') return path.join(config(), kind + '.json');
  if (!ctx.project || !['todos', 'sources'].includes(kind)) throw new Error('无法识别要恢复的数据类型。');
  const root = path.join(ctx.cache, hash(ctx.project).slice(0,16));
  if (root === ctx.project || root.startsWith(ctx.project + path.sep)) throw new Error('数据目录必须位于项目之外。');
  return path.join(root, kind + '.json');
}
export function readDocument(ctx, kind) {
  const fallback = kind === 'preferences' ? {} : [];
  return readJson(dataFile(ctx, kind), fallback);
}
function rows(kind, doc) {
  if (kind === 'preferences') return Object.entries(doc).map(([id, value]) => ({ id, value }));
  const items = kind === 'todos' && !Array.isArray(doc) ? doc.items : doc;
  if (!Array.isArray(items)) throw new Error('本地数据格式异常，无法安全保存。');
  return items;
}
function keyed(kind, items) {
  const result = new Map();
  for (const [index, item] of items.entries()) {
    const id = kind === 'sources' ? item?.alias : kind === 'workspaces' ? item?.path : item?.id;
    if (typeof id !== 'string' || !id || result.has(id)) throw new Error('本地数据包含缺失或重复的编号。');
    result.set(id, { item, index });
  }
  return result;
}
function diff(kind, before, after) {
  const old = keyed(kind, rows(kind, before)), next = keyed(kind, rows(kind, after));
  return [...new Set([...old.keys(), ...next.keys()])].filter(id => !isDeepStrictEqual(old.get(id)?.item, next.get(id)?.item))
    .map(id => ({ id, before: old.get(id) ?? null, after: next.get(id) ?? null }));
}
function merge(kind, current, changes, check = true, sequence = 1) {
  const items = rows(kind, current), byId = keyed(kind, items);
  for (const change of changes) {
    if (check && !isDeepStrictEqual(byId.get(change.id)?.item, change.before?.item)) throw new Error('同一条数据已被修改，请刷新后再保存。');
  }
  const changed = new Set(changes.map(c => c.id));
  const next = [...byId].filter(([id]) => !changed.has(id)).map(([, row]) => row.item);
  const insertions = changes.filter(change => change.after).toSorted((a, b) => a.after.index - b.after.index);
  for (const change of insertions) {
    next.splice(Math.min(next.length, change.after.index), 0, change.after.item);
  }
  if (kind === 'preferences') return Object.fromEntries(next.map(row => [row.id, row.value]));
  if (kind === 'todos') return { nextSeq: Math.max(sequence, current.nextSeq || 1,
    ...[...items, ...next].map(row => Number(/^T-(\d+)$/.exec(row.id)?.[1] || 0) + 1)), items: next, ...(current.creates && { creates: current.creates }) };
  return next;
}
function locked(ctx, key, run) {
  const dir = historyDirectory(ctx);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const release = lockfile.lockSync(path.join(dir, hash(key)), { realpath: false, stale: 30_000 });
  try { return run(); } finally { release(); }
}
function commit(ctx, kind, action, target, changes, next, parent) {
  const entry = start(ctx, action, target || changes.map(c => c.id).join(', '));
  Object.assign(entry, { kind, changes, parent });
  atomicJson(filename(ctx, entry.id), entry);
  try { atomicJson(dataFile(ctx, kind), next); }
  catch (error) { finish(ctx, entry, 'failed'); throw error; }
  try { finish(ctx, entry, 'success'); }
  catch (cause) {
    throw new Error(`「${action}」已写入，但操作日志未完成（${entry.id}）。请先核对当前数据，再决定是否重试。
${cause.message}`, { cause });
  }
  return next;
}
export function saveDocument(ctx, kind, before, after, action, target = '') {
  return locked(ctx, dataFile(ctx, kind), () => {
    const current = readDocument(ctx, kind);
    const changes = diff(kind, before, after);
    if (!changes.length) return current;
    let next;
    try { next = merge(kind, current, changes, true, after.nextSeq); }
    catch (err) { finish(ctx, start(ctx, action, target), 'failed'); throw err; }
    if (kind === 'todos' && after.creates) {
      const receipts = new Map((current.creates ?? []).map(r => [r.key, r]));
      for (const receipt of after.creates) {
        if (receipts.has(receipt.key) && !isDeepStrictEqual(receipts.get(receipt.key), receipt)) throw new Error('待办提交标识冲突。');
        receipts.set(receipt.key, receipt);
      }
      next.creates = [...receipts.values()];
    }
    return commit(ctx, kind, action, target, changes, next);
  });
}
const actionPlugins = new Map([
  ['创建 Git 快照','git-safety'], ['结束进程','port-radar'], ['写入 AI 工具配置','ai-harness'],
  ['同步项目规则','ai-harness'], ['配置 AI 工具','ai-harness'], ['安装 Skill','ai-harness'], ['卸载 Skill','ai-harness'],
]);
function publicEntry(entry) {
  const { id, project, action, target, caller, at, finished, parent } = entry;
  let status = entry.status;
  if (status === 'pending' && Number.isInteger(entry.pid)) {
    try { process.kill(entry.pid, 0); } catch (err) { if (err.code === 'ESRCH') status = 'interrupted'; }
  }
  const pluginId = entry.pluginId ?? (entry.remote?.undo || action.includes('飞书记录') ? 'quiteer-plugin-feishu-tables' : actionPlugins.get(action));
  return { id, project, action, target, caller, at, finished, parent, status, ...(pluginId && { pluginId }), restoreUncertain: Boolean(entry.restoreUncertain),
    restorable: Boolean((entry.changes?.length && (status === 'success' || status === 'interrupted')) ||
      (entry.archive && status === 'success') || (entry.remote?.undo && status === 'success' && !entry.restoring && !entry.restoreUncertain && !entry.restoredAt)) };
}
export function listHistory(ctx, filter = {}, unreadable) {
  const dir = historyDirectory(ctx);
  if (!fs.existsSync(dir)) return [];
  const needle = String(filter.search || '').trim().toLowerCase();
  const aliases = { snapshot: '快照', todo: '待办', workspace: '工作区', daemon: '守护进程', lock: '锁' };
  return fs.readdirSync(dir).filter(name => name.endsWith('.json')).flatMap(name => {
    let entry;
    try {
      entry = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
      if (entry?.id !== name.slice(0, -5) || typeof entry.action !== 'string' ||
          [entry.target, entry.caller, entry.project].some(value => value != null && typeof value !== 'string')) {
        throw new Error('历史记录格式异常：' + name);
      }
    } catch (err) {
      if (err.code === 'ENOENT') return [];
      if (!unreadable) throw err;
      unreadable.push(name);
      return [];
    }
    if (!entry || (filter.project && entry.project !== filter.project)) return [];
    const row = publicEntry(entry);
    if (filter.pluginId && row.pluginId !== filter.pluginId) return [];
    if (filter.status && filter.status !== row.status) return [];
    return !needle || (Object.hasOwn(aliases, needle) && row.action.includes(aliases[needle])) || [row.action, row.target, row.caller, row.project, row.id].some(v => v?.toLowerCase().includes(needle)) ? [row] : [];
  }).toSorted((a, b) => b.at - a.at || b.id.localeCompare(a.id));
}
export function lookupHistory(ctx, id) {
  const entry = readJson(filename(ctx, id), null);
  if (!entry || entry.id !== id) throw new Error('这条历史已不存在，请刷新。');
  return entry;
}
function restoration(ctx, entry) {
  if (!publicEntry(entry).restorable) throw new Error('此操作没有可恢复的本地数据。');
  const scope = { ...ctx, project: entry.project };
  const current = readDocument(scope, entry.kind);
  const existing = keyed(entry.kind, rows(entry.kind, current));
  // Older journals keyed workspace changes by id. Recover the path from the stored row.
  const original = entry.kind === 'workspaces' ? entry.changes.map(c => ({ ...c, id: c.after?.item.path ?? c.before?.item.path ?? c.id })) : entry.changes;
  const changes = original.map(c => ({ id: c.id, before: existing.get(c.id) ?? null, after: c.before }));
  if (entry.kind === 'todos') {
    for (const change of changes) {
      if (change.after) change.after = { ...change.after, item: { ...change.after.item,
        revision: Math.max(change.before?.item.revision ?? 0, change.after.item.revision ?? 0) + 1 } };
    }
  }
  const token = hash(JSON.stringify([entry.id, entry.project, entry.kind, changes]));
  const conflicts = original.filter(c => !isDeepStrictEqual(existing.get(c.id)?.item, c.after?.item)).length;
  return { scope, current, changes, token, conflicts };
}
export function previewRestore(ctx, id) {
  const entry = lookupHistory(ctx, id);
  if (entry.archive) return archivePreview(ctx, entry);
  const { changes, token, conflicts } = restoration(ctx, entry);
  return { token, conflicts, kind: entry.kind, targets: changes.map(c => c.id) };
}
export function restoreHistory(ctx, id, confirmed, token) {
  if (confirmed !== true) throw new Error('恢复历史数据需要确认。');
  const entry = lookupHistory(ctx, id);
  if (entry.archive) return locked(ctx, id, () => restoreArchive(ctx, lookupHistory(ctx, id), token));
  return locked(ctx, dataFile({ ...ctx, project: entry.project }, entry.kind), () => {
    const { scope, changes, current, conflicts, token: actual } = restoration(ctx, lookupHistory(ctx, id));
    if (conflicts && !token) throw new Error('数据已有后续修改，请先预览，并携带预览编号确认恢复。');
    if (token && token !== actual) throw new Error('预览后数据已变化，请重新查看再恢复。');
    const next = merge(entry.kind, current, changes);
    const applied = diff(entry.kind, current, next);
    if (!applied.length) return { restored: false };
    commit(scope, entry.kind, '恢复历史数据', entry.target, applied, next, id);
    return { restored: true };
  });
}
export function removeHistory(ctx, id, confirmed) {
  if (confirmed !== true) throw new Error('清理操作记录需要确认。');
  return locked(ctx, id, () => removeEntry(ctx, id));
}
function removeEntry(ctx, id) {
  const entry = lookupHistory(ctx, id);
  if (publicEntry(entry).status === 'pending' || entry.restoring) throw new Error('该操作尚在执行或等待核对。');
  const record = start({ ...ctx, project: entry.project }, '清理操作记录', id);
  try {
    const archiveId = entry.archive ? id : entry.cleanupArchive;
    if (archiveId) {
      // Keep a retryable cleanup receipt before unlinking the original record.
      record.cleanupArchive = archiveId;
      if (entry.archive?.feishu || entry.cleanupFeishu) record.cleanupFeishu = true;
      atomicJson(filename(ctx, record.id), record);
    }
    fs.unlinkSync(filename(ctx, id));
    if (archiveId && !fs.existsSync(filename(ctx, archiveId))) {
      fs.rmSync(archiveBackup(ctx, { ...entry, id: archiveId, archive: entry.archive ?? { feishu: entry.cleanupFeishu } }), { recursive: true, force: true });
    }
    delete record.cleanupArchive;
    delete record.cleanupFeishu;
  }
  catch (err) { finish(ctx, record, 'failed'); throw err; }
  finish(ctx, record, 'success');
  return { removed: true };
}

const legacyFiles = ['task.md', 'meta.json', 'design.compact.json', 'assets', 'rows.json', 'summary.txt'];
function archiveDir(ctx, taskId) {
  if (!ctx.project || !taskId || taskId === '.' || taskId === '..' || path.win32.basename(taskId) !== taskId || taskId.includes(':') || taskId.includes('\0')) throw new Error('任务包编号无效。');
  return taskArchivePath(path.dirname(dataFile(ctx, 'todos')), taskId);
}
function archiveBackup(ctx, entry) {
  const scope = { ...ctx, project: entry.project };
  const dir = entry.archive?.feishu
    ? feishuCacheDir(path.dirname(dataFile(scope, 'todos'))) : historyDirectory(ctx);
  return path.join(dir, 'archives', entry.id);
}
function copyArchive(from, to, legacy = false) {
  if (!fs.lstatSync(from).isDirectory()) throw new Error('任务包目录无效。');
  fs.mkdirSync(to, { recursive: true, mode: 0o700 });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    if (legacy && !legacyFiles.includes(entry.name)) continue;
    const src = path.join(from, entry.name), dest = path.join(to, entry.name);
    if (entry.isDirectory()) copyArchive(src, dest);
    else if (entry.isFile()) fs.copyFileSync(src, dest, fs.constants.COPYFILE_FICLONE);
    else throw new Error('任务包包含无法备份的链接或特殊文件。');
  }
}
function archiveInventory(root, version, expected) {
  const files = new Map();
  const chunk = Buffer.allocUnsafe(64 * 1024);
  function scan(dir) {
    if (!fs.lstatSync(dir).isDirectory()) throw new Error('归档目录无效：' + dir);
    for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, item.name);
      const relative = path.relative(root, file).split(path.sep).join('/');
      if (item.isDirectory()) { scan(file); continue; }
      if (!item.isFile()) throw new Error('归档包含特殊文件：' + relative);
      const digest = createHash('sha256');
      const fd = fs.openSync(file, 'r');
      try {
        let length;
        while ((length = fs.readSync(fd, chunk, 0, chunk.length, null)) > 0) digest.update(chunk.subarray(0, length));
      } finally { fs.closeSync(fd); }
      files.set(relative, digest.digest('hex'));
    }
  }
  scan(root);
  if (expected) {
    for (const [name, digest] of expected) {
      if (files.get(name) !== digest) throw new Error('归档文件缺失或已改变：' + name);
    }
    if (files.size !== expected.length) throw new Error('归档文件清单已改变。');
  }
  if (!files.has('task.md')) throw new Error('归档缺少 task.md。');
  const assets = [...files.keys()].filter(name => name.startsWith('assets/')).length;
  if (Number.isInteger(version.assetCount) && assets !== version.assetCount) {
    throw new Error('归档附件数不符：预期 ' + version.assetCount + '，实际 ' + assets);
  }
  return [...files].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
}
export function retainArchive(ctx, taskId, version) {
  const dir = archiveDir(ctx, taskId);
  if (!Number.isSafeInteger(version.version) || version.version < 1) throw new Error('版本号无效');
  const from = ['r','v'].map(prefix => path.join(dir, prefix + version.version)).find(p => fs.existsSync(p))
    || (version.version === 1 && fs.existsSync(path.join(dir, 'task.md')) ? dir : null);
  if (!from) throw new Error('待清理的历史版本缺少数据。');
  const entry = start(ctx, '备份任务包旧版本', taskId + ' · r' + version.version);
  const feishu = path.dirname(dir) === feishuTasksDir(path.dirname(dataFile(ctx, 'todos')));
  entry.archive = { taskId, version, ...(feishu && { feishu }) };
  const backup = archiveBackup(ctx, entry);
  try {
    copyArchive(from, backup, from === dir);
    entry.archive.files = archiveInventory(backup, version);
    finish(ctx, entry, 'success');
  } catch (err) {
    fs.rmSync(backup, { recursive: true, force: true });
    finish(ctx, entry, 'failed'); throw err;
  }
}
function archivePreview(ctx, entry) {
  const dir = archiveDir({ ...ctx, project: entry.project }, entry.archive.taskId);
  const index = readJson(path.join(dir, 'index.json'), null);
  if (!index || !Array.isArray(index.versions)) throw new Error('无法读取当前任务包索引。');
  const files = archiveInventory(archiveBackup(ctx, entry), entry.archive.version, entry.archive.files);
  return { kind: 'archive', targets: [entry.target], conflicts: 0, token: hash(JSON.stringify([entry.id, entry.project, entry.archive, index, files])),
    description: '将在此任务包中新增一个本地版本，包含当时的表格、摘要和附件。' };
}
function restoreArchive(ctx, entry, token) {
  const scope = { ...ctx, project: entry.project };
  const dir = archiveDir(scope, entry.archive.taskId);
  const unlock = lockfile.lockSync(dir, { stale: 120_000 });
  try {
    const preview = archivePreview(ctx, entry);
    if (token && preview.token !== token) throw new Error('任务包在预览后已变化，请重新确认。');
    const indexFile = path.join(dir, 'index.json'), index = readJson(indexFile, null);
    if (!index || !Array.isArray(index.versions)) throw new Error('无法读取当前任务包索引。');
    if (index.versions.some(v => v.restoredFrom === entry.id)) return { restored: false };
    let n = Math.max(index.currentPullRev || 0, index.currentVersion || 0, ...index.versions.map(v => v.version)) + 1;
    while (['r','v'].some(p => fs.existsSync(path.join(dir, p + n)))) n++;
    const destination = path.join(dir, 'r' + n);
    const record = start(scope, '恢复本地任务包版本', entry.archive.taskId + ' · r' + n);
    record.parent = entry.id;
    const stage = fs.mkdtempSync(path.join(dir, '.restore-'));
    try {
      copyArchive(archiveBackup(ctx, entry), stage);
      const staged = archiveInventory(stage, entry.archive.version, entry.archive.files);
      if (hash(JSON.stringify([entry.id, entry.project, entry.archive, index, staged])) !== preview.token) {
        throw new Error('归档或索引在恢复期间已变化。');
      }
      fs.renameSync(stage, destination);
      index.versions.push({ ...entry.archive.version, version: n, pullRev: n, createdAt: new Date().toISOString(), pinned: true, restoredFrom: entry.id });
      index.currentPullRev = index.currentVersion = n;
      try { atomicJson(indexFile, index); }
      catch (error) { fs.rmSync(destination, { recursive: true, force: true }); throw error; }
    } catch (error) { finish(ctx, record, 'failed'); throw error; }
    finally { fs.rmSync(stage, { recursive: true, force: true }); }
    finish(ctx, record, 'success');
    return { restored: true, version: n };
  } finally { unlock(); }
}

export async function applyRemoteRestore(ctx, id, run) {
  const entry = locked(ctx, id, () => {
    const item = lookupHistory(ctx, id);
    if (!item.remote?.undo || !publicEntry(item).restorable) throw new Error('这条操作已恢复或正在恢复。');
    item.restoring = process.pid;
    atomicJson(filename(ctx, id), item);
    return item;
  });
  // A lost network response can follow a committed remote write. Keep the reservation
  // on uncertain outcomes so retrying cannot create a second Feishu record.
  try {
    await run(entry);
    entry.restoredAt = Date.now();
    delete entry.restoring;
  } catch (error) {
    delete entry.restoring;
    if (!error.beforeWrite) entry.restoreUncertain = true;
    throw error;
  } finally { atomicJson(filename(ctx, id), entry); }
  return { restored: true };
}

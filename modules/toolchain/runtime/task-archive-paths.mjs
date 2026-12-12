import fs from 'node:fs';
import path from 'node:path';

export const feishuCacheName = 'quiteer-plugin-feishu-tables';

export function migrateFeishuCache(root) {
  const parent = path.join(root, 'plugins');
  if (!plainDirectory(parent)) return;
  const old = path.join(parent, 'feishu-tables');
  const next = path.join(parent, feishuCacheName);
  if (!plainDirectory(old)) return;
  if (plainDirectory(next)) throw new Error('Both legacy and current Feishu cache directories exist.');
  try {
    fs.renameSync(old, next);
  } catch (error) {
    if (error.code !== 'ENOENT' || !plainDirectory(next)) throw error;
  }
}
export const feishuCacheDir = root => path.join(root, 'plugins', feishuCacheName);
export const feishuTasksDir = root => path.join(feishuCacheDir(root), 'tasks');

export function plainDirectory(dir) {
  const entry = fs.lstatSync(dir, { throwIfNoEntry: false });
  if (entry && !entry.isDirectory()) throw new Error('飞书缓存路径包含链接或非目录文件。');
  return Boolean(entry);
}

export function existingFeishuTasksDir(root) {
  if (!plainDirectory(path.join(root, 'plugins')) || !plainDirectory(feishuCacheDir(root))) return null;
  const directory = feishuTasksDir(root);
  return plainDirectory(directory) ? directory : null;
}

export function taskArchivePath(root, id) {
  if (!id || id === '.' || id === '..' || path.win32.basename(id) !== id || id.includes(':') || id.includes('\0')) {
    throw new Error('任务包编号无效。');
  }
  const directory = existingFeishuTasksDir(root);
  if (directory) {
    const scoped = path.join(directory, id);
    if (plainDirectory(scoped)) return scoped;
  }
  return path.join(root, 'tasks', id);
}

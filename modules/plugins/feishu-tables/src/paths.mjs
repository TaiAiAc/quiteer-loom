import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

import { feishuCacheDir, migrateFeishuCache, plainDirectory } from '../../../toolchain/runtime/task-archive-paths.mjs';

export { feishuCacheDir, feishuTasksDir, plainDirectory } from '../../../toolchain/runtime/task-archive-paths.mjs';

// Standalone CLI callers do not pass through LocalPluginStorage.
export function ensureFeishuCache(project, root) {
  const cache = path.resolve(feishuCacheDir(root));
  for (let dir = cache; ; dir = path.dirname(dir)) {
    const relative = path.relative(project, dir);
    if (relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep))) {
      throw new Error('飞书缓存必须位于宿主项目之外。');
    }
    plainDirectory(dir);
    if (dir === path.dirname(dir)) break;
  }
  migrateFeishuCache(root);
  fs.mkdirSync(cache, { recursive: true, mode: 0o700 });
  return cache;
}

export function shadowProjectDir(project, cacheBase) {
  return path.join(cacheBase, createHash('sha256').update(project).digest('hex').slice(0, 16));
}

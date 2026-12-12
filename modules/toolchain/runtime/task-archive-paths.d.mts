export const feishuCacheName: 'quiteer-plugin-feishu-tables';
export function migrateFeishuCache(root: string): void;
export function feishuCacheDir(root: string): string;
export function feishuTasksDir(root: string): string;
export function existingFeishuTasksDir(root: string): string | null;
export function plainDirectory(dir: string): boolean;
export function taskArchivePath(root: string, id: string): string;

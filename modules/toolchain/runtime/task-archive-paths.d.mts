export const feishuCacheName: 'feishu-tables';
export function feishuCacheDir(root: string): string;
export function feishuTasksDir(root: string): string;
export function existingFeishuTasksDir(root: string): string | null;
export function plainDirectory(dir: string): boolean;
export function taskArchivePath(root: string, id: string): string;

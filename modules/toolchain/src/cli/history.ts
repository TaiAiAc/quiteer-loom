import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { applyRemoteRestore, atomicJson, listHistory, lookupHistory, previewRestore, projectContext, readDocument, removeHistory, restoreHistory, saveDocument, traceOperation } from '../../runtime/operation-history.mjs';
import { ShadowWorkspace } from '../workspace/shadow-workspace.js';
import { openFeishuWorkspaceConfig } from '../plugins/market.js';
import { resolvePluginDir } from '../tools/sources-registry.js';

interface WorkspaceItem { id: string; path: string; name: string; folders?: string[]; sources?: unknown[] }
interface Request {
  action: string; pluginId?: string; destination?: string; id?: string; project?: string; search?: string; status?: string;
  confirmed?: boolean; token?: string; page?: number; key?: string; value?: string;
  before?: WorkspaceItem[]; after?: WorkspaceItem[];
  settings?: Record<string, string>;
}
function hydratedRegistry(data: WorkspaceItem[], commitLegacy?: () => void) {
  const migrations: WorkspaceItem[] = [];
  const result = data.map(ws => {
    const ctx = projectContext(ws.path);
    if (fs.existsSync(path.join(new ShadowWorkspace(ws.path).paths.rootDir, 'sources.json'))) {
      return { ...ws, sources: readDocument(ctx, 'sources') as unknown[] };
    }
    if (ws.sources?.length) migrations.push(ws);
    return ws;
  });
  const committed: string[] = [];
  try {
    if (commitLegacy) { commitLegacy(); committed.push('工作区登记'); }
    for (const ws of migrations) {
      saveDocument(projectContext(ws.path), 'sources', [], ws.sources!, '迁移旧版工作区链接');
      committed.push(ws.path);
    }
  } catch (error) {
    if (committed.length) throw new Error('已迁移 ' + committed.join('、') + '。后续步骤失败：' + String(error), { cause: error });
    throw error;
  }
  return result;
}
export async function historyRequest(request: Request) {
  const ctx = projectContext();
  const id = request.id || '';
  const filter = { pluginId: request.pluginId, project: request.project ? projectContext(request.project).project : '', search: request.search, status: request.status };
  const unreadable: string[] = [];
  const coverage = () => unreadable.length ? { incomplete: true, unreadable } : {};
  const exportRows = (items: ReturnType<typeof listHistory>) => unreadable.length ? { items, ...coverage() } : items;
  switch (request.action) {
    case 'list': {
      const all = listHistory(ctx, filter, unreadable);
      const page = Math.min(Math.max(0, Math.floor(request.page || 0)), Math.max(0, Math.ceil(all.length / 30) - 1));
      return { items: all.slice(page * 30, page * 30 + 30), total: all.length, page, ...coverage() };
    }
    case 'export': return exportRows(listHistory(ctx, filter, unreadable));
    case 'export-file': {
      const file = request.destination ? path.resolve(request.destination)
        : path.join(os.homedir(), '.config', 'quiteer-loom', 'exports', '操作记录-' + randomUUID() + '.json');
      if (request.destination) {
        const host = projectContext(request.project || process.cwd()).project;
        let ancestor = path.dirname(file);
        while (!fs.existsSync(ancestor)) ancestor = path.dirname(ancestor);
        const physical = path.resolve(fs.realpathSync(ancestor), path.relative(ancestor, file));
        const relative = path.relative(host, physical);
        if (!relative || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep))) {
          throw new Error('请选择宿主项目以外的导出位置。');
        }
      }
      const data = listHistory(ctx, filter, unreadable);
      return traceOperation(ctx, '导出操作记录', '', () => {
        if (request.destination) {
          const temp = path.join(path.dirname(file), '.' + randomUUID() + '.json');
          try {
            atomicJson(temp, exportRows(data));
            fs.linkSync(temp, file); // Publish complete data without overwriting an existing file.
          } finally { fs.rmSync(temp, { force: true }); }
        } else { atomicJson(file, exportRows(data)); }
        return { path: file, count: data.length, ...coverage() };
      });
    }
    case 'preview':
    case 'restore': {
      const entry = lookupHistory(ctx, id);
      if (filter.project && (!entry.project || path.relative(filter.project, entry.project) !== '')) {
        throw new Error('该操作记录不属于指定项目：' + filter.project);
      }
      if (!entry.remote) return request.action === 'preview' ? { ...previewRestore(ctx, id), project: entry.project }
        : restoreHistory(ctx, id, request.confirmed === true, request.token);
      const plugin = resolvePluginDir('quiteer-plugin-feishu-tables');
      if (!plugin) throw new Error('找不到飞书表格插件。');
      const { createTableRequest } = await import(pathToFileURL(path.join(plugin, 'src', 'feishu-client.mjs')).href);
      const { previewRecord, writeTrackedRecord } = await import(pathToFileURL(path.join(plugin, 'src', 'record-history.mjs')).href);
      const api = await createTableRequest(entry.project ? openFeishuWorkspaceConfig(new ShadowWorkspace(entry.project)) : undefined);
      if (request.action === 'preview') return { ...await previewRecord(entry, api), project: entry.project };
      if (request.confirmed !== true) throw new Error('写回飞书原表需要确认。');
      return applyRemoteRestore(ctx, id, async item => {
        const record = item.remote!;
        try {
          const preview = await previewRecord({ ...item, restoring: false }, api);
          if (request.token && request.token !== preview.token) throw new Error('预览后记录已变化。');
        } catch (error) { throw Object.assign(new Error(String(error)), { beforeWrite: true }); }
        await writeTrackedRecord(projectContext(item.project), record.url, record.undo, {
          id: record.undo === 'create' ? undefined : record.recordId, tableId: record.tableId,
          fields: record.previous, stamp: record.after?.stamp, confirm: true,
        }, { request: api, expected: record, label: '恢复飞书记录', parent: id });
      });
    }
    case 'remove': return removeHistory(ctx, id, request.confirmed === true);
    case 'registry-read': return hydratedRegistry(readDocument(ctx, 'workspaces') as WorkspaceItem[]);
    case 'registry-write': {
      const current = readDocument(ctx, 'workspaces') as WorkspaceItem[];
      const before = request.before ?? current;
      const after = request.after;
      if (!Array.isArray(after) || !Array.isArray(before) || !after.every(ws => ws?.id && typeof ws.name === 'string' && ws.path && path.isAbsolute(ws.path))) {
        throw new Error('工作区数据无效。');
      }
      // Sources have a project-level store. Preserve the legacy copy while editing registry metadata.
      const stripMirror = (list: WorkspaceItem[]) => list.map(ws => {
        const old = current.find(item => item.path === ws.path);
        if (!old || !fs.existsSync(path.join(new ShadowWorkspace(ws.path).paths.rootDir, 'sources.json'))) return ws;
        const { sources: _sources, ...metadata } = ws;
        return Object.hasOwn(old, 'sources') ? { ...metadata, sources: old.sources } : metadata;
      });
      const result = saveDocument(ctx, 'workspaces', stripMirror(before), stripMirror(after), '修改工作区');
      return hydratedRegistry(result);
    }
    case 'preferences-read': return readDocument(ctx, 'preferences');
    case 'preferences-import': {
      const current = readDocument(ctx, 'preferences') as Record<string,string>;
      const legacy = Object.fromEntries(Object.entries(request.settings || {}).filter(([key, val]) =>
        ['last_project', 'notify', 'theme'].includes(key) && typeof val === 'string' && !Object.hasOwn(current, key)));
      return saveDocument(ctx, 'preferences', current, { ...current, ...legacy }, '迁移旧版工作台设置');
    }
    case 'preferences-set': {
      if (!request.key || !/^[A-Za-z][a-zA-Z0-9_.-]{0,80}$/.test(request.key) || typeof request.value !== 'string') throw new Error('工作台设置无效。');
      const current = readDocument(ctx, 'preferences') as Record<string,string>;
      saveDocument(ctx, 'preferences', current, { ...current, [request.key]: request.value }, '更改工作台设置', request.key);
      return { saved: true };
    }
    default: throw new Error('未知的操作记录命令。');
  }
}
export async function runHistoryCli(args: string[]) {
  const arg = (name: string) => { const i = args.indexOf(name); return i < 0 ? undefined : args[i + 1]; };
  if (args[0] === '--input') {
    console.log(JSON.stringify(await historyRequest(JSON.parse(fs.readFileSync(0, 'utf8')))));
    return;
  }
  const projects = args.flatMap((value, index) => {
    if (value === '--project') return [args[index + 1]];
    if (value.startsWith('--project=')) return [value.slice('--project='.length)];
    return [];
  });
  if (projects.length > 1 || projects.some(value => !value?.trim() || value.startsWith('--'))) {
    throw new Error('--project 需要一个有效目录参数。');
  }
  const [action = 'list', id] = args;
  const result = await historyRequest({ action, id, destination: action === 'export-file' && id && !id.startsWith('--') ? id : undefined, project: projects[0], search: arg('--search'), status: arg('--status'),
    page: Number(arg('--page') || 0), token: arg('--token'), confirmed: args.includes('--yes'), key: arg('--key'), value: arg('--value') });
  console.log(JSON.stringify(result, null, 2));
}
async function readCliRegistry() {
  const ctx = projectContext();
  const dir = path.join(os.homedir(), '.config', 'quiteer-loom');
  const database = path.join(dir, 'quiteer.db');
  if (!fs.existsSync(path.join(dir, 'workspaces.json')) && fs.existsSync(database)) {
    const { DatabaseSync } = await import('node:sqlite').catch(() => {
      throw new Error('请先在桌面工作台打开一次旧版工作区，或使用随安装包提供的 CLI 完成迁移。');
    });
    const db = new DatabaseSync(database, { readOnly: true });
    try {
      if (db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='workspaces'").get()) {
        const rows = db.prepare('SELECT id, name, primary_path, folders_json, sources_json FROM workspaces ORDER BY sort_order').all();
        const legacy = rows.map(row => ({ id: String(row.id), name: String(row.name), path: String(row.primary_path),
          folders: JSON.parse(String(row.folders_json)), sources: JSON.parse(String(row.sources_json)) }));
        if (legacy.length) return { data: legacy as WorkspaceItem[], commitLegacy: () => saveDocument(ctx, 'workspaces', [], legacy, '迁移旧版工作区') };
      }
    } finally { db.close(); }
  }
  return { data: readDocument(ctx, 'workspaces') as WorkspaceItem[], commitLegacy: undefined };
}

export async function cliWorkspaces(args: string[]) {
  const ctx = projectContext();
  const [action = 'list', target, name] = args;
  if (action === 'add' && (!target || !fs.statSync(target, { throwIfNoEntry: false })?.isDirectory())) {
    throw new Error('工作区目录无效：' + (target || ''));
  }
  const { data, commitLegacy } = await readCliRegistry();
  if (action === 'list') return console.log(JSON.stringify(hydratedRegistry(data, commitLegacy)));
  if (!target) throw new Error('请指定工作区编号或目录。');
  const root = projectContext(target).project;
  const matches = data.filter(item => item.id === target);
  const byPath = data.find(item => path.relative(item.path, root) === '');
  if (!byPath && matches.length > 1) throw new Error('多个工作区具有相同编号，请使用完整目录路径。');
  const existing = byPath ?? matches[0];
  if (action !== 'add' && !existing) throw new Error('工作区不存在。');
  let after = data;
  let operation = '';
  if (action === 'add') {
    if (!existing) {
      const ws = { id: 'ws-' + randomUUID(), name: name || path.basename(root), path: root, folders: [root], sources: [] };
      after = [ws, ...data];
      operation = '新增工作区';
    }
  } else if (action === 'rename' && name?.trim()) {
    after = data.map(item => item === existing ? { ...item, name: name.trim() } : item);
    operation = '修改工作区名称';
  } else if (action === 'remove' && args.includes('--yes')) {
    after = data.filter(item => item !== existing);
    operation = '移除工作区';
  } else throw new Error('用法 shadow-check workspaces rename <工作区> <名称> 或 remove <工作区> --yes');
  commitLegacy?.();
  try {
    if (operation) saveDocument(ctx, 'workspaces', data, after, operation, existing?.id ?? after[0].id);
  } catch (error) {
    if (commitLegacy) throw new Error('已迁移旧版工作区登记。后续步骤失败：' + String(error), { cause: error });
    throw error;
  }
  console.log('OK: ' + action + ' ' + (existing?.path || root));
}

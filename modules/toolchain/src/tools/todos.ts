import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ShadowWorkspace } from '../workspace/shadow-workspace.js';
import { projectContext, saveDocument } from '../../runtime/operation-history.mjs';

export type TodoPriority = 'high' | 'normal';
export type TodoStatus = 'pending' | 'in-progress' | 'done';

export interface TodoAttachment {
  id: string;
  name: string;
  mimeType: string;
  sha256: string;
  path: string;
  sizeBytes: number;
  createdAt: string;
}

export interface TodoAttachmentInput {
  name?: string;
  mimeType?: string;
  dataBase64: string;
}

/**
 * 工作区人类待办实体（区别于 AI 模糊记忆，是因 Harness 调度正忙而暂存的显式任务）
 * 严格存放在 ~/.cache/shadow-toolchain/<project-hash>/todos.json，
 * 粘贴的截图/图片按 SHA-256 去重存入同目录 assets-pool/，100% 零侵入宿主仓库。
 */
export interface WorkspaceTodo {
  id: string;
  title: string;
  note?: string;
  contentHtml?: string;
  attachments?: TodoAttachment[];
  priority: TodoPriority;
  status: TodoStatus;
  createdAt: string;
  completedAt?: string;
}

interface TodoStoreFile {
  nextSeq: number;
  items: WorkspaceTodo[];
}

function normalizeFsPath(p: string): string {
  const resolved = path.resolve(p);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/**
 * 若当前目录属于某个多文件夹工作区（~/.config/quiteer-loom/workspaces.json），
 * 则统一映射到该工作区的主目录（path）存储待办，实现同一项目多子仓共享待办队列。
 */
function resolveTodoWorkspace(workspace: ShadowWorkspace): ShadowWorkspace {
  try {
    const regPath = path.join(os.homedir(), '.config', 'quiteer-loom', 'workspaces.json');
    if (!fs.existsSync(regPath)) return workspace;
    const raw = JSON.parse(fs.readFileSync(regPath, 'utf8')) as Array<{
      path?: string;
      folders?: string[];
    }>;
    if (!Array.isArray(raw)) throw new Error('工作区配置格式无效。');
    const target = normalizeFsPath(workspace.paths.projectRoot);
    for (const ws of raw) {
      if (!ws?.path) continue;
      const allFolders = Array.isArray(ws.folders) && ws.folders.length > 0 ? ws.folders : [ws.path];
      if (allFolders.some((f) => typeof f === 'string' && normalizeFsPath(f) === target)) {
        if (normalizeFsPath(ws.path) === target) return workspace;
        return new ShadowWorkspace(ws.path, path.dirname(workspace.paths.rootDir));
      }
    }
  } catch (cause) {
    throw new Error('读取工作区配置失败，无法确定待办所属项目。', { cause });
  }
  return workspace;
}

function todosFilePath(workspace: ShadowWorkspace): string {
  return path.join(resolveTodoWorkspace(workspace).paths.rootDir, 'todos.json');
}

function assetsPoolDir(workspace: ShadowWorkspace): string {
  return path.join(resolveTodoWorkspace(workspace).paths.rootDir, 'assets-pool');
}

function extFromMime(mimeType: string): string {
  const m = mimeType.toLowerCase();
  if (m.includes('png')) return '.png';
  if (m.includes('jpeg') || m.includes('jpg')) return '.jpg';
  if (m.includes('webp')) return '.webp';
  if (m.includes('gif')) return '.gif';
  if (m.includes('svg')) return '.svg';
  return '.png';
}

function stripHtmlToPlain(html?: string): string | undefined {
  if (!html) return undefined;
  const plain = html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|pre|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return plain || undefined;
}

function maxTodoSeq(items: WorkspaceTodo[]): number {
  return items.reduce((max, t) => {
    const m = t.id.match(/^T-(\d+)$/);
    return m ? Math.max(max, Number.parseInt(m[1], 10)) : max;
  }, 0);
}

/**
 * 读取待办存储（兼容旧版纯数组 todos.json 与新版 { nextSeq, items } 格式），
 * 保证 nextSeq 单调递增、删除任务后永不回收旧编号。
 */
function readTodoStore(workspace: ShadowWorkspace): TodoStoreFile {
  const file = todosFilePath(workspace);
  if (!fs.existsSync(file)) {
    return { nextSeq: 1, items: [] };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
    if (Array.isArray(parsed)) {
      const items = parsed as WorkspaceTodo[];
      return { nextSeq: maxTodoSeq(items) + 1, items };
    }
    if (parsed && typeof parsed === 'object') {
      const obj = parsed as { nextSeq?: unknown; items?: unknown };
      if (!Array.isArray(obj.items)) throw new Error('待办列表格式无效。');
      const items = obj.items as WorkspaceTodo[];
      const persistedNext = Number.isInteger(obj.nextSeq) ? Number(obj.nextSeq) : 1;
      return { nextSeq: Math.max(1, persistedNext, maxTodoSeq(items) + 1), items };
    }
  } catch (error) {
    throw new Error('读取待办数据失败，请检查本地存储。', { cause: error });
  }
  throw new Error('待办数据格式异常。');
}

function saveTodoStore(workspace: ShadowWorkspace, before: TodoStoreFile, store: TodoStoreFile, action: string, id: string): void {
  const actual = resolveTodoWorkspace(workspace);
  const normalized: TodoStoreFile = {
    nextSeq: Math.max(1, store.nextSeq, maxTodoSeq(store.items) + 1),
    items: store.items,
  };
  saveDocument(projectContext(actual.paths.projectRoot, path.dirname(actual.paths.rootDir)), 'todos', before, normalized, action, id);
}

function materializeTodoAttachments(
  workspace: ShadowWorkspace,
  inputs?: TodoAttachmentInput[],
): TodoAttachment[] {
  if (!inputs || inputs.length === 0) return [];
  workspace.ensureInitialized();
  const poolDir = assetsPoolDir(workspace);
  fs.mkdirSync(poolDir, { recursive: true });

  const results: TodoAttachment[] = [];
  for (const item of inputs) {
    if (!item?.dataBase64) continue;
    let mimeType = item.mimeType || 'image/png';
    let rawBase64 = item.dataBase64.trim();
    const dataUrlMatch = rawBase64.match(/^data:([^;]+);base64,(.+)$/s);
    if (dataUrlMatch) {
      mimeType = dataUrlMatch[1] || mimeType;
      rawBase64 = dataUrlMatch[2];
    }
    const buf = Buffer.from(rawBase64, 'base64');
    if (buf.length === 0) continue;
    const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
    const shortHash = sha256.slice(0, 16);
    const ext = extFromMime(mimeType);
    const filePath = path.join(poolDir, `${shortHash}${ext}`);
    if (!fs.existsSync(filePath)) {
      fs.writeFileSync(filePath, buf);
    }
    results.push({
      id: `att-${shortHash.slice(0, 8)}`,
      name: item.name?.trim() || `paste-${shortHash.slice(0, 6)}${ext}`,
      mimeType,
      sha256,
      path: filePath,
      sizeBytes: buf.length,
      createdAt: new Date().toISOString(),
    });
  }
  return results;
}

export function listWorkspaceTodos(
  workspace: ShadowWorkspace,
  statusFilter?: TodoStatus | 'all',
): WorkspaceTodo[] {
  const { items } = readTodoStore(workspace);
  if (!statusFilter || statusFilter === 'all') {
    return items;
  }
  return items.filter((t) => t.status === statusFilter);
}

export function addWorkspaceTodo(
  workspace: ShadowWorkspace,
  input: {
    title: string;
    note?: string;
    contentHtml?: string;
    attachments?: TodoAttachmentInput[];
    priority?: TodoPriority;
  },
): WorkspaceTodo {
  const store = readTodoStore(workspace);
  const assignedSeq = store.nextSeq;
  const before = structuredClone(store);
  store.nextSeq = assignedSeq + 1;

  const attachments = materializeTodoAttachments(workspace, input.attachments);
  const plainNote = input.note?.trim() || stripHtmlToPlain(input.contentHtml);

  const todo: WorkspaceTodo = {
    id: `T-${String(assignedSeq).padStart(2, '0')}`,
    title: input.title.trim(),
    note: plainNote,
    contentHtml: input.contentHtml?.trim() || undefined,
    attachments: attachments.length > 0 ? attachments : undefined,
    priority: input.priority ?? 'normal',
    status: 'pending',
    createdAt: new Date().toISOString(),
  };

  store.items.unshift(todo);
  saveTodoStore(workspace, before, store, '新增待办', todo.id);
  return todo;
}

export function updateWorkspaceTodoStatus(
  workspace: ShadowWorkspace,
  id: string,
  status: TodoStatus,
): WorkspaceTodo {
  const store = readTodoStore(workspace);
  const target = store.items.find((t) => t.id.toLowerCase() === id.trim().toLowerCase());
  const before = structuredClone(store);
  if (!target) {
    throw new Error(`Todo not found or already deleted: ${id}`);
  }
  target.status = status;
  target.completedAt = status === 'done' ? new Date().toISOString() : undefined;
  saveTodoStore(workspace, before, store, '更新待办状态', id);
  return target;
}

export function editWorkspaceTodo(
  workspace: ShadowWorkspace,
  input: {
    id: string;
    title?: string;
    note?: string;
    contentHtml?: string;
    attachments?: TodoAttachmentInput[];
    keepAttachmentIds?: string[];
    priority?: TodoPriority;
    status?: TodoStatus;
  },
): WorkspaceTodo {
  const store = readTodoStore(workspace);
  const target = store.items.find((t) => t.id.toLowerCase() === input.id.trim().toLowerCase());
  const before = structuredClone(store);
  if (!target) throw new Error(`Todo not found or already deleted: ${input.id}`);
  if (typeof input.title === 'string' && input.title.trim()) target.title = input.title.trim();
  if (typeof input.contentHtml === 'string') {
    target.contentHtml = input.contentHtml.trim() || undefined;
    if (typeof input.note !== 'string') {
      target.note = stripHtmlToPlain(target.contentHtml);
    }
  }
  if (typeof input.note === 'string') target.note = input.note.trim() || undefined;
  if (input.keepAttachmentIds || input.attachments) {
    const existing = target.attachments ?? [];
    const kept = input.keepAttachmentIds
      ? existing.filter((a) => input.keepAttachmentIds!.includes(a.id))
      : existing;
    const added = materializeTodoAttachments(workspace, input.attachments);
    const merged = [...kept, ...added];
    target.attachments = merged.length > 0 ? merged : undefined;
  }
  if (input.priority) target.priority = input.priority;
  if (input.status) {
    target.status = input.status;
    target.completedAt = input.status === 'done' ? new Date().toISOString() : undefined;
  }
  saveTodoStore(workspace, before, store, '编辑待办', input.id);
  return target;
}

export function deleteWorkspaceTodo(workspace: ShadowWorkspace, id: string): WorkspaceTodo[] {
  const store = readTodoStore(workspace);
  const before = structuredClone(store);
  store.items = store.items.filter(
    (t) => t.id.toLowerCase() !== id.trim().toLowerCase(),
  );
  saveTodoStore(workspace, before, store, '删除待办', id);
  return store.items;
}

export function formatTodosCompact(todos: WorkspaceTodo[]): string {
  if (todos.length === 0) {
    return '[Workspace Todos: 0 items]';
  }
  const pendingCount = todos.filter((t) => t.status !== 'done').length;
  const lines = [`[Workspace Todos: ${pendingCount} pending / ${todos.length} total]`];
  for (const t of todos) {
    const icon = t.status === 'done' ? 'x' : t.status === 'in-progress' ? '~' : ' ';
    const prio = t.priority === 'high' ? ' [P1]' : '';
    const att = t.attachments && t.attachments.length > 0 ? ` (${t.attachments.length} img)` : '';
    const note = t.note ? ` — ${t.note.replace(/\s+/g, ' ').slice(0, 80)}` : '';
    lines.push(`- [${icon}] ${t.id}${prio}: ${t.title}${att}${note}`);
  }
  return lines.join('\n');
}

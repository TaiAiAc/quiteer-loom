import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { ShadowWorkspace } from '../workspace/shadow-workspace.js';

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

function todosFilePath(workspace: ShadowWorkspace): string {
  return path.join(workspace.paths.rootDir, 'todos.json');
}

function assetsPoolDir(workspace: ShadowWorkspace): string {
  return path.join(workspace.paths.rootDir, 'assets-pool');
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
  const file = todosFilePath(workspace);
  let list: WorkspaceTodo[] = [];
  if (fs.existsSync(file)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (Array.isArray(parsed)) list = parsed as WorkspaceTodo[];
    } catch {
      list = [];
    }
  }
  if (!statusFilter || statusFilter === 'all') {
    return list;
  }
  return list.filter((t) => t.status === statusFilter);
}

function saveTodos(workspace: ShadowWorkspace, list: WorkspaceTodo[]): void {
  workspace.ensureInitialized();
  fs.writeFileSync(todosFilePath(workspace), JSON.stringify(list, null, 2) + '\n', 'utf8');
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
  const list = listWorkspaceTodos(workspace, 'all');
  const nextNum =
    list.reduce((max, t) => {
      const m = t.id.match(/^T-(\d+)$/);
      return m ? Math.max(max, Number.parseInt(m[1], 10)) : max;
    }, 0) + 1;

  const attachments = materializeTodoAttachments(workspace, input.attachments);
  const plainNote = input.note?.trim() || stripHtmlToPlain(input.contentHtml);

  const todo: WorkspaceTodo = {
    id: `T-${String(nextNum).padStart(2, '0')}`,
    title: input.title.trim(),
    note: plainNote,
    contentHtml: input.contentHtml?.trim() || undefined,
    attachments: attachments.length > 0 ? attachments : undefined,
    priority: input.priority ?? 'normal',
    status: 'pending',
    createdAt: new Date().toISOString(),
  };

  list.unshift(todo);
  saveTodos(workspace, list);
  return todo;
}

export function updateWorkspaceTodoStatus(
  workspace: ShadowWorkspace,
  id: string,
  status: TodoStatus,
): WorkspaceTodo {
  const list = listWorkspaceTodos(workspace, 'all');
  const target = list.find((t) => t.id.toLowerCase() === id.trim().toLowerCase());
  if (!target) {
    throw new Error(`Todo not found: ${id}`);
  }
  target.status = status;
  target.completedAt = status === 'done' ? new Date().toISOString() : undefined;
  saveTodos(workspace, list);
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
  const list = listWorkspaceTodos(workspace, 'all');
  const target = list.find((t) => t.id.toLowerCase() === input.id.trim().toLowerCase());
  if (!target) throw new Error(`Todo not found: ${input.id}`);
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
  saveTodos(workspace, list);
  return target;
}

export function deleteWorkspaceTodo(workspace: ShadowWorkspace, id: string): WorkspaceTodo[] {
  const list = listWorkspaceTodos(workspace, 'all').filter(
    (t) => t.id.toLowerCase() !== id.trim().toLowerCase(),
  );
  saveTodos(workspace, list);
  return list;
}

export function formatTodosCompact(todos: WorkspaceTodo[]): string {
  if (todos.length === 0) {
    return '[Workspace Todos: 0 items]';
  }
  const pendingCount = todos.filter((t) => t.status !== 'done').length;
  const lines = [`[Workspace Todos: ${pendingCount} pending / ${todos.length} total]`];
  for (const t of todos) {
    const icon = t.status === 'done' ? 'x' : t.status === 'in-progress' ? '~' : ' ';
    const prio = t.priority === 'high' ? '[HIGH] ' : '';
    const note = t.note ? ` — ${t.note.replace(/\s+/g, ' ').slice(0, 140)}` : '';
    const imgs =
      t.attachments && t.attachments.length > 0
        ? ' ' + t.attachments.map((a) => `[img: ${a.path}]`).join(' ')
        : '';
    lines.push(`- [${icon}] ${t.id} ${prio}${t.title}${note}${imgs}`);
  }
  return lines.join('\n');
}

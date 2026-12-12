import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import type { AgentCaller, FeishuTaskComment, FeishuTaskDetail, FeishuTaskListOptions, FeishuTaskOperation, FeishuTaskResult, FeishuTaskSummary, GetDiagnosticsResult, TriggerLintResult } from '@shadow/protocol';
import { z } from 'zod';
import { loadGitSafety } from '../plugins/devops-adapter.js';
import { resolvePluginDir } from './sources-registry.js';

export const FEISHU_TASK_TIMEOUT_MS = 80_000;
const commentLimit = 3000;
const guidSchema = z.string().regex(/^[\w-]{1,100}$/, '任务或清单 GUID 无效。');
const comment = z.string().trim().min(1).refine(value => [...value].length <= commentLimit, '评论最多 3000 个字符。');
const commentInput = z.object({ task_guid: guidSchema, comment });

const feishuTaskInputs = {
  list: z.object({ tasklist: guidSchema.optional(), status: z.enum(['open', 'completed']).optional(), mine: z.boolean().optional() })
    .refine(value => !(value.mine && value.tasklist), '请在 --mine 和 --tasklist 中选择一项。'),
  show: z.object({ task_guid: guidSchema }),
  claim: z.object({ task_guid: guidSchema, comment: comment.optional() }),
  report: z.object({ task_guid: guidSchema, comment, complete: z.boolean().optional(), requireCleanCheck: z.boolean().optional() }),
};

type RawTask = FeishuTaskDetail['task'] & {
  completed_at?: string;
  updated_at?: string;
  due?: FeishuTaskSummary['due'];
  tasklists?: { tasklist_guid: string }[];
};
interface Page<T> { items?: T[]; has_more?: boolean; page_token?: string }
interface Tasklist { guid: string; name: string }
export type TaskRequest = <T>(method: 'GET' | 'POST' | 'PATCH', route: string,
  options?: { params?: Record<string, string>; body?: object; signal?: AbortSignal }) => Promise<T>;
type TaskError = Extract<FeishuTaskResult, { ok: false }>['error'];

class TaskFailure extends Error {
  constructor(public readonly code: string, message: string, public readonly apiCode?: number, public readonly commentId?: string) {
    super(message);
  }
}

export function feishuTaskFailure(error: unknown, fallback = 'FEISHU_TASK_UNAVAILABLE'): Extract<FeishuTaskResult, { ok: false }> {
  const err = error as (Error & Partial<TaskError>) | undefined;
  return { ok: false, error: {
    code: typeof err?.code === 'string' && err.code.startsWith('FEISHU_TASK_') ? err.code : fallback,
    message: err?.message ?? '飞书任务操作失败。',
    ...(err?.apiCode ? { apiCode: err.apiCode } : {}),
    ...(err?.commentId ? { commentId: err.commentId } : {}),
  } };
}

export async function openFeishuTaskApi() {
  const plugin = resolvePluginDir('quiteer-plugin-feishu-tables');
  if (!plugin) throw new TaskFailure('FEISHU_TASK_UNAVAILABLE', '未找到内置飞书插件。');
  const entry = pathToFileURL(path.join(plugin, 'src', 'task-client.mjs')).href;
  const { createTaskRequest } = await import(entry) as { createTaskRequest: () => TaskRequest };
  return new FeishuTaskApi(createTaskRequest());
}

function unconfirmedComment() {
  return new TaskFailure('FEISHU_TASK_WRITE_UNCONFIRMED', '飞书未确认评论写入，请先核对评论再重试。');
}

function completed(task: RawTask): boolean {
  return Number(task.completed_at ?? 0) > 0;
}

export class FeishuTaskApi {
  constructor(private readonly request: TaskRequest) {}

  private async pages<T>(route: string, params: Record<string, string> = {}): Promise<T[]> {
    const items: T[] = [];
    const seen = new Set<string>();
    let token: string | undefined;
    do {
      const page: Page<T> = await this.request('GET', route, {
        params: { ...params, page_size: '50', ...(token ? { page_token: token } : {}) },
      });
      if (!page || (page.items !== undefined && !Array.isArray(page.items))) {
        throw new TaskFailure('FEISHU_TASK_API_ERROR', '飞书返回的任务分页响应无效。');
      }
      items.push(...(page.items ?? []));
      if (!page.has_more) break;
      token = page.page_token;
      if (!token || seen.has(token)) throw new TaskFailure('FEISHU_TASK_API_ERROR', '飞书返回的任务分页标记无效。');
      seen.add(token);
    } while (token);
    return items;
  }

  async listTasklists(): Promise<Tasklist[]> {
    return (await this.pages<Tasklist>('tasklists')).map(({ guid, name }) => ({ guid, name }));
  }

  async list(options: FeishuTaskListOptions, includeTaskDetails = false): Promise<FeishuTaskSummary[]> {
    const { tasklist, status } = options;
    const route = tasklist ? `tasklists/${tasklist}/tasks` : 'tasks';
    const params: Record<string, string> = tasklist ? {} : { type: 'my_tasks' };
    if (status) params.completed = String(status === 'completed');
    const tasks = await this.pages<RawTask>(route, params);
    // The tasklist endpoint returns TaskSummary without the displayed task ID or updated_at.
    if (includeTaskDetails && tasklist) {
      for (let i = 0; i < tasks.length; i += 6) {
        await Promise.all(tasks.slice(i, i + 6).map(async (task, index) => {
          if (!task.updated_at || !task.task_id) tasks[i + index] = await this.get(task.guid);
        }));
      }
    }
    return tasks.map(task => ({
      task_guid: task.guid,
      ...(task.task_id ? { task_id: task.task_id } : {}),
      title: task.summary ?? '',
      status: completed(task) ? 'completed' : 'open',
      due: task.due,
      updated_at: task.updated_at,
      tasklists: [...new Set([...(tasklist ? [tasklist] : []), ...(task.tasklists ?? []).map(list => list.tasklist_guid)])],
    }));
  }

  async get(taskGuid: string): Promise<RawTask> {
    const data = await this.request<{ task: RawTask }>('GET', `tasks/${guidSchema.parse(taskGuid)}`);
    if (data?.task?.guid !== taskGuid) throw new TaskFailure('FEISHU_TASK_API_ERROR', '飞书未返回所请求的任务。');
    return data.task;
  }

  async show(taskGuid: string, includeMemberNames = false): Promise<FeishuTaskDetail> {
    const [task, comments] = await Promise.all([
      this.get(taskGuid),
      this.pages<FeishuTaskDetail['comments'][number]>('comments', { resource_type: 'task', resource_id: taskGuid }),
    ]);
    if (!includeMemberNames) return { task, comments };
    const members = Array.isArray(task.members) ? task.members.filter(member => member?.type === 'user') : [];
    const people = [...members, ...comments.map(entry => entry.creator)];
    const names = new Map<string, string>();
    const ids = new Set<string>();
    for (const person of people) {
      const id = person?.id;
      if (typeof id !== 'string' || !/^ou_[\w-]+$/.test(id)) continue;
      ids.add(id);
      if (typeof person.name === 'string' && person.name.trim()) names.set(id, person.name.trim());
    }
    const missing = [...ids].filter(id => !names.has(id));
    const signal = AbortSignal.timeout(3500);
    let memberNamesNeedAuthorization = false;
    for (let offset = 0; offset < missing.length && !signal.aborted; offset += 10) {
      const batch = missing.slice(offset, offset + 10);
      try {
        const result = await this.request<{ users?: { user_id: string; name?: string }[] }>(
          'POST', '/open-apis/contact/v3/users/basic_batch',
          { params: { user_id_type: 'open_id' }, body: { user_ids: batch }, signal },
        );
        for (const user of result?.users ?? []) {
          if (batch.includes(user.user_id) && user.name?.trim()) names.set(user.user_id, user.name.trim());
        }
      } catch (error) {
        memberNamesNeedAuthorization = (error as TaskError).code === 'FEISHU_TASK_SCOPE_REQUIRED';
        break;
      }
      if (offset + 10 < missing.length) await new Promise(resolve => setTimeout(resolve, 220));
    }
    return { task, comments, memberNames: Object.fromEntries(names), memberNamesNeedAuthorization };
  }

  async postComment(taskGuid: string, text: string): Promise<string> {
    return (await this.createComment(taskGuid, text)).id;
  }

  async createComment(taskGuid: string, text: string): Promise<FeishuTaskComment> {
    const body = { resource_type: 'task', resource_id: guidSchema.parse(taskGuid), content: comment.parse(text) };
    try {
      const data = await this.request<{ comment?: Partial<FeishuTaskComment> }>('POST', 'comments', { body });
      if (!data?.comment?.id) throw unconfirmedComment();
      return { ...data.comment, id: data.comment.id, content: data.comment.content ?? body.content };
    } catch (error) {
      if ((error as TaskError).code === 'FEISHU_TASK_UNAVAILABLE') throw unconfirmedComment();
      throw error;
    }
  }

  async setCompletion(taskGuid: string, target: boolean, beforePatch: () => Promise<void>): Promise<'changed' | 'already_completed' | 'already_open'> {
    if (completed(await this.get(taskGuid)) === target) return target ? 'already_completed' : 'already_open';
    await beforePatch();
    try {
      const result = await this.request<{ task?: RawTask }>('PATCH', `tasks/${taskGuid}`, {
        body: { task: { completed_at: target ? String(Date.now()) : '0' }, update_fields: ['completed_at'] },
      });
      if (result?.task?.guid !== taskGuid || completed(result.task) !== target) {
        throw new TaskFailure('FEISHU_TASK_WRITE_UNCONFIRMED', '飞书未确认任务状态，请先核对任务再重试。');
      }
      return 'changed';
    } catch (error) {
      // Another user or Harness may have completed it between GET and PATCH.
      if (target && (error as TaskError).apiCode === 1470400 && completed(await this.get(taskGuid))) return 'already_completed';
      throw error;
    }
  }
}

function policyPath() {
  return path.join(os.homedir(), '.config', 'quiteer-loom', 'feishu-tasks.json');
}

export async function taskSettings(allowComplete?: boolean): Promise<{ allowComplete: boolean }> {
  const file = policyPath();
  if (allowComplete === undefined) {
    try {
      const { allowComplete: saved } = JSON.parse(await readFile(file, 'utf8'));
      return { allowComplete: saved === true };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { allowComplete: false };
      throw new TaskFailure('FEISHU_TASK_SETTINGS_ERROR', '无法读取飞书任务的完成权限设置。');
    }
  }
  const temporary = file + '.' + randomUUID() + '.tmp';
  try {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(temporary, JSON.stringify({ allowComplete }) + '\n', { mode: 0o600, flag: 'wx' });
    await rename(temporary, file);
    return { allowComplete };
  } catch {
    throw new TaskFailure('FEISHU_TASK_SETTINGS_ERROR', '无法保存飞书任务的完成权限设置。');
  } finally {
    await rm(temporary, { force: true }).catch(() => {});
  }
}

export async function requireCleanFeishuCheck(
  lint: () => Promise<TriggerLintResult>,
  diagnose: (lintFailure: string | null) => Promise<GetDiagnosticsResult>,
): Promise<void> {
  const scan = await lint();
  const result = await diagnose(scan.lintFailure ?? null);
  const freshness = result.typecheckFreshness?.status;
  if (!scan.scannedFiles.length || scan.lintFailure || result.lintFailure || result.summary.errorCount !== 0
    || (freshness !== 'complete' && freshness !== 'not_applicable')) {
    const detail = result.compactText.trim();
    throw new TaskFailure('FEISHU_TASK_DIAGNOSTICS_FAILED', '严格诊断未通过，飞书任务未回填。' + (detail ? '\n' + detail : ''));
  }
}

interface OperationContext {
  projectRoot: string;
  caller?: AgentCaller;
  requireCleanCheck: () => Promise<void>;
  createSnapshot?: Awaited<ReturnType<typeof loadGitSafety>>['createGitSafetySnapshot'];
  openApi?: () => Promise<FeishuTaskApi>;
  completionAllowed?: () => Promise<boolean>;
  signal?: AbortSignal;
}

export async function runFeishuTask(operation: FeishuTaskOperation, raw: unknown, context: OperationContext): Promise<FeishuTaskResult> {
  const input = raw ?? {};
  const openApi = context.openApi ?? openFeishuTaskApi;
  const assertCompletionAllowed = async () => {
    const allowed = context.completionAllowed ? await context.completionAllowed() : (await taskSettings()).allowComplete;
    if (!allowed) throw new TaskFailure('FEISHU_TASK_COMPLETION_DISABLED', '「允许 Harness 标记完成」未开启。');
  };

  try {
    if (operation === 'list') {
      const options = feishuTaskInputs.list.parse(input);
      return { ok: true, data: { tasks: await (await openApi()).list(options) } };
    }
    if (operation === 'show') {
      const { task_guid } = feishuTaskInputs.show.parse(input);
      return { ok: true, data: await (await openApi()).show(task_guid) };
    }
    if (operation === 'claim') {
      const { task_guid, comment: note } = feishuTaskInputs.claim.parse(input);
      const api = await openApi();
      await api.get(task_guid);
      context.signal?.throwIfAborted();
      const git = promisify(execFile);
      const { stdout } = await git('git', ['-C', context.projectRoot, 'rev-parse', '--abbrev-ref', 'HEAD']);
      context.signal?.throwIfAborted();
      const createSnapshot = context.createSnapshot ?? (await loadGitSafety()).createGitSafetySnapshot;
      const snapshot = await createSnapshot(context.projectRoot, 'feishu-task-claim');
      const content = JSON.stringify({
        action: 'claim', project: path.basename(context.projectRoot), branch: stdout.trim(),
        snapshot: { ref: snapshot.refName, sha: snapshot.sha }, caller: context.caller ?? 'unknown',
        ...(note ? { comment: note } : {}),
      });
      const commentId = await api.postComment(task_guid, content);
      return { ok: true, data: { task_guid, commentId, snapshot: { ref: snapshot.refName, sha: snapshot.sha } } };
    }
    const report = feishuTaskInputs.report.parse(input);
    if (report.complete) await assertCompletionAllowed();
    if (report.requireCleanCheck) await context.requireCleanCheck();
    const api = await openApi();
    if (report.complete) {
      await api.get(report.task_guid);
      await assertCompletionAllowed();
    }
    const commentId = await api.postComment(report.task_guid, report.comment);
    if (!report.complete) return { ok: true, data: { task_guid: report.task_guid, commentId } };
    try {
      const completion = await api.setCompletion(report.task_guid, true, assertCompletionAllowed);
      return { ok: true, data: { task_guid: report.task_guid, commentId, completion } };
    } catch (error) {
      const failure = feishuTaskFailure(error);
      return { ok: false, error: { ...failure.error, commentId, message: '评论已回填，任务完成状态未确认。' + failure.error.message } };
    }
  } catch (error) {
    if (error instanceof z.ZodError) {
      return feishuTaskFailure(new TaskFailure('FEISHU_TASK_INVALID_INPUT', error.issues.map(issue =>
        [issue.path.join('.'), issue.message].filter(Boolean).join(' ')).join('；')));
    }
    return feishuTaskFailure(error);
  }
}

export async function runDesktopFeishuTasks(action: 'list' | 'show' | 'comment', input: unknown): Promise<FeishuTaskResult> {
  try {
    if (action === 'show') {
      const { task_guid } = feishuTaskInputs.show.parse(input);
      return { ok: true, data: await (await openFeishuTaskApi()).show(task_guid, true) };
    }
    if (action === 'comment') {
      const { task_guid, comment: text } = commentInput.parse(input);
      return { ok: true, data: await (await openFeishuTaskApi()).createComment(task_guid, text) };
    }
    const options = feishuTaskInputs.list.parse(input);
    const api = await openFeishuTaskApi();
    const [tasklists, tasks] = await Promise.all([api.listTasklists(), api.list(options, true)]);
    return { ok: true, data: { tasklists, tasks } };
  } catch (error) {
    return feishuTaskFailure(error);
  }
}

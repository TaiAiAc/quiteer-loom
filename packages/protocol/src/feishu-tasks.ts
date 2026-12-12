export const feishuTaskMethods = {
  list: 'list_feishu_tasks',
  show: 'get_feishu_task',
  claim: 'claim_feishu_task',
  report: 'report_feishu_task',
} as const;

export const feishuTaskTool = (method: string) => 'quiteer-plugin-feishu-tables_' + method;

export type FeishuTaskOperation = keyof typeof feishuTaskMethods;
export type FeishuTaskMethod = typeof feishuTaskMethods[FeishuTaskOperation];
export type FeishuTaskStatus = 'open' | 'completed';

export interface FeishuTaskListOptions {
  tasklist?: string;
  status?: FeishuTaskStatus;
  mine?: boolean;
}

export interface FeishuTaskSummary {
  task_guid: string;
  task_id?: string;
  title: string;
  status: FeishuTaskStatus;
  due?: { timestamp: string; is_all_day?: boolean };
  updated_at?: string;
  tasklists: string[];
}

export interface FeishuTaskComment {
  id: string;
  content: string;
  created_at?: string;
  creator?: { id?: string; name?: string };
  reply_to_comment_id?: string;
}

export interface FeishuTaskDetail {
  task: Record<string, unknown> & { guid: string; task_id?: string; summary?: string; description?: string };
  comments: FeishuTaskComment[];
  memberNames?: Record<string, string>;
  memberNamesNeedAuthorization?: boolean;
}

export type FeishuTaskResult<T = unknown> =
  | { ok: true; data: T }
  | { ok: false; error: { code: string; message: string; apiCode?: number; commentId?: string } };

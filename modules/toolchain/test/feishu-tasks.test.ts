import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { FeishuTaskResult, GetDiagnosticsResult } from '@shadow/protocol';
import { createTaskRequest, taskApiError } from '../../plugins/feishu-tables/src/task-client.mjs';
import { IpcServer } from '../src/ipc/server.js';
import { createShadowMcpServer } from '../src/mcp/server.js';
import { FeishuTaskApi, feishuTaskFailure, requireCleanFeishuCheck, runFeishuTask, type TaskRequest } from '../src/tools/feishu-tasks.js';
import { ShadowWorkspace } from '../src/workspace/shadow-workspace.js';

const exec = promisify(execFile);
const taskGuid = 'task-1';
const task = { guid: taskGuid, task_id: 't1002325', summary: 'Check release', description: 'Full description', completed_at: '0',
  updated_at: '1720000000000', tasklists: [{ tasklist_guid: 'list-1' }] };
const comment = { id: 'comment-1', content: 'Review' };

test('Task v2 uses the official personal endpoints, paginates and returns compact list rows', async () => {
  const routes: string[] = [];
  const request: TaskRequest = async <T>(method: string, route: string, options?: Parameters<TaskRequest>[2]) => {
    routes.push(method + ' ' + route);
    let result: unknown;
    switch (route) {
      case 'tasklists':
        result = { items: [{ guid: 'list-1', name: 'Release' }] };
        break;
      case 'tasks':
        assert.equal(options?.params?.type, 'my_tasks');
        assert.equal(options?.params?.completed, 'false');
        result = options?.params?.page_token ? { items: [{ guid: 'task-2', summary: 'Legacy task' }] }
          : { items: [task], has_more: true, page_token: 'next' };
        break;
      case 'tasklists/list-1/tasks':
        assert.equal(options?.params?.completed, 'true');
        assert.equal(options?.params?.type, undefined);
        result = { items: [{ guid: taskGuid, summary: task.summary, completed_at: '123' }] };
        break;
      case 'tasks/task-1':
        result = { task: { ...task, completed_at: '123' } };
        break;
      case 'comments':
        if (method === 'GET') {
          assert.equal(options?.params?.resource_type, 'task');
          assert.equal(options?.params?.resource_id, taskGuid);
          result = { items: [comment] };
        } else {
          assert.deepEqual(options?.body, { resource_type: 'task', resource_id: taskGuid, content: 'Review' });
          result = { comment };
        }
        break;
      default: assert.fail(route);
    }
    return result as T;
  };
  const api = new FeishuTaskApi(request);
  assert.deepEqual(await api.listTasklists(), [{ guid: 'list-1', name: 'Release' }]);
  const summary = await api.list({ mine: true, status: 'open' });
  assert.deepEqual(summary.map(row => row.task_guid), [taskGuid, 'task-2']);
  assert.equal(summary[0].task_id, task.task_id);
  assert.ok(!('task_id' in summary[1]));
  assert.equal(summary[0].status, 'open');
  assert.ok(!('description' in summary[0]));
  assert.ok(!('comments' in summary[0]));
  const fromList = await api.list({ tasklist: 'list-1', status: 'completed' }, true);
  assert.equal(fromList[0].task_id, task.task_id);
  assert.equal(fromList[0].updated_at, task.updated_at);
  assert.equal(fromList[0].status, 'completed');
  assert.deepEqual(fromList[0].tasklists, ['list-1']);
  assert.deepEqual((await api.show(taskGuid)).comments, [comment]);
  assert.equal(await api.postComment(taskGuid, 'Review'), comment.id);
  assert.equal(routes.filter(route => route === 'GET tasks').length, 2);
});

test('desktop task details resolve user names once per open ID and retain details without the scope', async () => {
  const owner = { id: 'ou_owner', type: 'user', role: 'assignee' };
  const follower = { id: 'ou_follower', type: 'user', role: 'follower', name: '已有姓名' };
  const app = { id: 'ou_app', type: 'app', role: 'follower' };
  const entries = [{ ...comment, creator: { id: owner.id } }, { id: 'comment-2', content: 'More', creator: { id: follower.id } }];
  let deny = false;
  let lookups = 0;
  const api = new FeishuTaskApi(async <T>(method: string, route: string, options?: Parameters<TaskRequest>[2]) => {
    if (route === 'tasks/task-1') return { task: { ...task, members: [owner, follower, app] } } as T;
    if (route === 'comments') return { items: entries } as T;
    assert.equal(route, '/open-apis/contact/v3/users/basic_batch');
    assert.equal(method, 'POST');
    assert.deepEqual(options?.params, { user_id_type: 'open_id' });
    assert.deepEqual(options?.body, { user_ids: [owner.id] });
    lookups++;
    if (deny) throw Object.assign(new Error('scope missing'), { code: 'FEISHU_TASK_SCOPE_REQUIRED' });
    return { users: [{ user_id: owner.id, name: '查到的姓名' }] } as T;
  });
  assert.equal((await api.show(taskGuid)).memberNames, undefined);
  assert.equal(lookups, 0);
  assert.deepEqual((await api.show(taskGuid, true)).memberNames, { [owner.id]: '查到的姓名', [follower.id]: '已有姓名' });
  deny = true;
  const fallback = await api.show(taskGuid, true);
  assert.equal(fallback.memberNamesNeedAuthorization, true);
  assert.deepEqual(fallback.memberNames, { [follower.id]: '已有姓名' });
  assert.deepEqual(fallback.comments, entries);
});

test('desktop comment creation returns the confirmed comment and treats a missing ID as unconfirmed', async () => {
  let confirmed = true;
  const api = new FeishuTaskApi(async <T>(method: string, route: string, options?: Parameters<TaskRequest>[2]) => {
    assert.equal(method, 'POST');
    assert.equal(route, 'comments');
    assert.deepEqual(options?.body, { resource_type: 'task', resource_id: taskGuid, content: '第一行\n第二行' });
    return { comment: confirmed ? { id: 'posted', creator: { id: 'ou_author' } } : {} } as T;
  });
  assert.deepEqual(await api.createComment(taskGuid, ' 第一行\n第二行 '), {
    id: 'posted', content: '第一行\n第二行', creator: { id: 'ou_author' },
  });
  confirmed = false;
  await assert.rejects(api.createComment(taskGuid, '第一行\n第二行'), { code: 'FEISHU_TASK_WRITE_UNCONFIRMED' });
});

test('OAuth transport preserves scope errors from HTTP, and the official CLI uses a personal token', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'loom-feishu-oauth-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'session.json');
  await writeFile(file, JSON.stringify({ accessToken: 'test-user-token' }));
  const request = createTaskRequest({ secretsPath: file, fetchImpl: async (url: URL, init: RequestInit) => {
    assert.equal(url.href, 'https://open.feishu.cn/open-apis/task/v2/tasks?type=my_tasks');
    assert.equal((init.headers as Record<string, string>).Authorization, 'Bearer test-user-token');
    assert.ok(init.signal instanceof AbortSignal);
    return new Response(JSON.stringify({ code: 99991672, msg: 'Missing task scope' }), { status: 403 });
  } });
  await assert.rejects(request('GET', 'tasks', { params: { type: 'my_tasks' } }), {
    code: 'FEISHU_TASK_SCOPE_REQUIRED', apiCode: 99991672, message: /请重新扫码补授权/,
  });
  await writeFile(file, JSON.stringify({ authMode: 'lark-cli' }));
  const cli = createTaskRequest({ secretsPath: file, cliRequest: async (method: string, endpoint: string) => {
    assert.equal(method, 'GET');
    assert.equal(endpoint, '/open-apis/task/v2/tasklists');
    throw Object.assign(new Error('Missing scope'), { code: 99991679 });
  } });
  await assert.rejects(cli('GET', 'tasklists'), { code: 'FEISHU_TASK_SCOPE_REQUIRED', apiCode: 99991679 });
});

test('completion skips redundant PATCH, rechecks races and uses zero to reopen', async () => {
  let completedAt = '123';
  let patches = 0;
  let race = false;
  const api = new FeishuTaskApi(async <T>(method: string, route: string, options?: Parameters<TaskRequest>[2]) => {
    assert.equal(route, 'tasks/task-1');
    if (method === 'PATCH') {
      patches++;
      const body = options?.body as { task: { completed_at: string }; update_fields: string[] };
      assert.deepEqual(body.update_fields, ['completed_at']);
      completedAt = body.task.completed_at;
      if (race) throw taskApiError(1470400);
    }
    return { task: { ...task, completed_at: completedAt } } as T;
  });
  const check = async () => {};
  assert.equal(await api.setCompletion(taskGuid, true, check), 'already_completed');
  assert.equal(patches, 0);
  assert.equal(await api.setCompletion(taskGuid, false, check), 'changed');
  assert.equal(completedAt, '0');
  assert.equal(await api.setCompletion(taskGuid, false, check), 'already_open');
  race = true;
  assert.equal(await api.setCompletion(taskGuid, true, check), 'already_completed');
  assert.equal(patches, 2);
});

test('report rejects disabled completion and incomplete or failing strict diagnostics before remote writes', async () => {
  const input = { task_guid: taskGuid, comment: '验收通过', complete: true, requireCleanCheck: true };
  const diagnose = (status: 'complete' | 'timeout', errorCount: number) => ({
    summary: { errorCount }, typecheckFreshness: { status }, compactText: 'fixture diagnostics',
  }) as GetDiagnosticsResult;
  const scan = async () => ({ scannedFiles: ['.'], durationMs: 1 });
  let opens = 0;
  const context = {
    projectRoot: process.cwd(),
    openApi: async () => { opens++; throw Error('unexpected remote request'); },
    completionAllowed: async () => false,
    requireCleanCheck: async () => { assert.fail('disabled guard should run first'); },
  };
  const disabled = await runFeishuTask('report', input, context);
  assert.equal(!disabled.ok && disabled.error.code, 'FEISHU_TASK_COMPLETION_DISABLED');
  for (const result of [diagnose('complete', 1), diagnose('timeout', 0)]) {
    const attempt = await runFeishuTask('report', input, { ...context,
      completionAllowed: async () => true,
      requireCleanCheck: () => requireCleanFeishuCheck(scan, async () => result),
    });
    assert.equal(!attempt.ok && attempt.error.code, 'FEISHU_TASK_DIAGNOSTICS_FAILED');
  }
  assert.equal(opens, 0);
});

test('a completion failure returns the confirmed comment ID, while already completed tasks still receive the report', async () => {
  let state = '1';
  const requests: string[] = [];
  const api = new FeishuTaskApi(async <T>(method: string, route: string) => {
    requests.push(method + ' ' + route);
    if (method === 'PATCH') throw taskApiError(99991672);
    return (route === 'comments' ? { comment } : { task: { ...task, completed_at: state } }) as T;
  });
  const context = { projectRoot: process.cwd(), completionAllowed: async () => true, openApi: async () => api,
    requireCleanCheck: async () => {} };
  const input = { task_guid: taskGuid, comment: 'Review', complete: true };
  const result = await runFeishuTask('report', input, context);
  assert.deepEqual(result, { ok: true, data: { task_guid: taskGuid, commentId: comment.id, completion: 'already_completed' } });
  assert.ok(!requests.includes('PATCH tasks/task-1'));
  state = '0';
  const partial = await runFeishuTask('report', input, context);
  assert.equal(!partial.ok && partial.error.commentId, comment.id);
  assert.equal(!partial.ok && partial.error.apiCode, 99991672);
});

test('claim comments identify the current Git project, branch and Loom snapshot', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'loom-feishu-claim-'));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
  const git = (args: string[]) => exec('git', ['-C', root, ...args]);
  await git(['init', '-b', 'feature/task']);
  await git(['-c', 'user.name=QA', '-c', 'user.email=qa@example.invalid', 'commit', '--allow-empty', '-m', 'init']);
  let content: { action: string; project: string; branch: string; snapshot: { ref: string; sha: string }; comment: string } | undefined;
  const api = new FeishuTaskApi(async <T>(method: string, _route: string, options?: Parameters<TaskRequest>[2]) => {
    if (method === 'GET') return { task } as T;
    assert.ok(options?.body && 'content' in options.body && typeof options.body.content === 'string');
    content = JSON.parse(options.body.content);
    return { comment } as T;
  });
  const result = await runFeishuTask('claim', { task_guid: taskGuid, comment: '接管中' }, {
    projectRoot: root, caller: 'codex', openApi: async () => api, requireCleanCheck: async () => {},
  });
  assert.equal(result.ok, true);
  assert.equal(content?.action, 'claim');
  assert.equal(content?.project, path.basename(root));
  assert.equal(content?.branch, 'feature/task');
  assert.equal(content?.comment, '接管中');
  assert.match(content!.snapshot.ref, /^refs\/quiteer-snapshots\//);
  assert.ok((await git(['rev-parse', content!.snapshot.ref])).stdout.startsWith(content!.snapshot.sha));
});

test('CLI and MCP both surface structured permissions failures over IPC', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'loom-feishu-ipc-'));
  const workspace = new ShadowWorkspace(root, path.join(os.tmpdir(), 'loom-task-ipc-cache'));
  const ipc = new IpcServer(workspace.paths.socketPath);
  const denied = feishuTaskFailure(taskApiError(99991672));
  ipc.register('list_feishu_tasks', raw => {
    assert.equal((raw as { status?: string }).status, 'open');
    return denied;
  });
  await ipc.start();
  t.after(async () => {
    await ipc.stop();
    if (process.platform !== 'win32') await rm(workspace.paths.rootDir, { recursive: true, force: true });
    await rm(root, { recursive: true, force: true });
  });
  const [front, back] = InMemoryTransport.createLinkedPair();
  const server = createShadowMcpServer(root, 'codex', path.dirname(workspace.paths.rootDir));
  const client = new Client({ name: 'task-test', version: '1.0.0' });
  await server.connect(back);
  await client.connect(front);
  t.after(async () => { await client.close(); await server.close(); });
  const names = (await client.listTools()).tools.map(tool => tool.name);
  for (const name of ['list_feishu_tasks', 'get_feishu_task', 'claim_feishu_task', 'report_feishu_task']) {
    assert.ok(names.includes('quiteer-plugin-feishu-tables_' + name));
  }
  const failure = await client.callTool({ name: 'quiteer-plugin-feishu-tables_list_feishu_tasks', arguments: { status: 'open' } });
  assert.equal(failure.isError, true);
  assert.deepEqual(JSON.parse((failure.content as { text: string }[])[0].text) as FeishuTaskResult, denied);
  await assert.rejects(exec(process.execPath, ['--import', 'tsx', 'src/cli/daemon-cli.ts',
    'feishu-tasks', 'list', '--project', root, '--cache-dir', path.dirname(workspace.paths.rootDir), '--status', 'open', '--json']),
  (error: unknown) => {
    const { code, stdout } = error as { code: number; stdout: string };
    assert.equal(code, 1);
    assert.deepEqual(JSON.parse(stdout), denied);
    return true;
  });
});

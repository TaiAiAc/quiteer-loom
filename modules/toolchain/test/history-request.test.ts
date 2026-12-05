import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { cliWorkspaces, historyRequest, runHistoryCli } from '../src/cli/history.js';
import { listHistory, projectContext, traceOperation } from '../runtime/operation-history.mjs';

test('the desktop and CLI history handler restores a Feishu record once and exports only the filtered metadata', async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-history-api-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  t.mock.method(os, 'homedir', () => home);
  const exists = fs.existsSync;
  t.mock.method(fs, 'existsSync', (file: string) =>
    !/^lark-cli(?:\.cmd|\.exe)?$/i.test(path.basename(String(file))) && exists(file));
  const secrets = path.join(home, '.config', 'quiteer-loom', 'secrets');
  fs.mkdirSync(secrets, { recursive: true });
  fs.writeFileSync(path.join(secrets, 'feishu-session.json'), JSON.stringify({ accessToken: 'fixture-token' }));

  let rows = [{ record_id: 'first', fields: { Title: 'private cell' } }];
  let created = 0;
  t.mock.method(globalThis, 'fetch', async (url: URL, options: RequestInit) => {
    assert.equal(url.origin, 'https://open.feishu.cn');
    const api = url.pathname;
    let data: unknown;
    if (api.endsWith('/fields')) data = { items: [{ field_name: 'Title', type: 1 }] };
    else if (options.method === 'GET' && api.endsWith('/records')) data = { items: rows };
    else if (options.method === 'DELETE' && api.endsWith('/records/first')) {
      rows = []; data = {};
    } else if (options.method === 'POST' && api.endsWith('/records')) {
      const record = { record_id: 'new-' + ++created, fields: JSON.parse(String(options.body)).fields };
      rows.push(record); data = { record };
    } else throw new Error('unexpected fixture API ' + api);
    return Response.json({ code: 0, data });
  });
  const { writeTrackedRecord } = await import('../../plugins/feishu-tables/src/record-history.mjs');
  const ctx = projectContext(home);
  await writeTrackedRecord(ctx, 'https://test.feishu.cn/base/appA?table=tblA', 'delete', { id: 'first', confirm: true });
  assert.equal(rows.length, 0);
  const id = listHistory(ctx)[0].id;
  const preview = await historyRequest({ action: 'preview', id });
  assert.match(preview.description, /新记录/);
  assert.equal(preview.project, ctx.project);
  for (const action of ['preview', 'restore']) {
    await assert.rejects(historyRequest({ action, id, project: path.join(home, 'other'), token: preview.token, confirmed: true }), /不属于指定项目/);
  }
  assert.equal(created, 0);
  await assert.rejects(historyRequest({ action: 'restore', id }), /确认/);
  await historyRequest({ action: 'restore', id, token: preview.token, confirmed: true });
  assert.deepEqual(rows, [{ record_id: 'new-1', fields: { Title: 'private cell' } }]);
  await assert.rejects(historyRequest({ action: 'restore', id, confirmed: true }), /已恢复/);
  assert.equal(created, 1);
  assert.ok(listHistory(ctx).some(row => row.parent === id && row.project === home));
  const exported = await historyRequest({ action: 'export-file', search: '飞书', project: home });
  const data = fs.readFileSync(exported.path, 'utf8');
  assert.equal(JSON.parse(data).length, 2);
  assert.doesNotMatch(data, /private cell|fixture-token|导出操作记录/);
  await historyRequest({ action: 'remove', id, confirmed: true });
  assert.equal(rows[0].fields.Title, 'private cell');
});

test('a first CLI edit migrates SQLite-only workspaces and an intentionally empty registry stays empty', async t => {
  const { DatabaseSync } = await import('node:sqlite');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-registry-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  t.mock.method(os, 'homedir', () => home);
  t.mock.method(console, 'log', () => {});
  const config = path.join(home, '.config', 'quiteer-loom');
  const project = path.join(home, 'repository');
  fs.mkdirSync(project);
  fs.mkdirSync(config, { recursive: true });
  const db = new DatabaseSync(path.join(config, 'quiteer.db'));
  db.exec('CREATE TABLE workspaces (id TEXT, name TEXT, primary_path TEXT, folders_json TEXT, sources_json TEXT, sort_order INTEGER)');
  db.prepare('INSERT INTO workspaces VALUES (?,?,?,?,?,0)').run('legacy', '旧名称', project, JSON.stringify([project]), '[]');
  db.close();
  await assert.rejects(cliWorkspaces(['add', path.join(home, 'missing')]), /目录无效/);
  await assert.rejects(cliWorkspaces(['add', path.join(config, 'quiteer.db')]), /目录无效/);
  await cliWorkspaces(['rename', 'legacy', '新名称']);
  assert.equal((await historyRequest({ action: 'registry-read' }))[0].name, '新名称');
  await assert.rejects(cliWorkspaces(['remove', 'legacy']), /--yes/);
  await cliWorkspaces(['remove', 'legacy', '--yes']);
  await cliWorkspaces(['list']);
  assert.deepEqual(await historyRequest({ action: 'registry-read' }), []);
});

test('history supports English action searches and exports to an explicit outside path', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-history-export-'));
  t.after(() => fs.rmSync(root, {recursive:true,force:true}));
  t.mock.method(os, 'homedir', () => root);
  const project = path.join(root, 'project');
  fs.mkdirSync(project);
  await traceOperation(projectContext(project), '创建 Git 快照', 'v1', () => true);
  const request = {action:'export-file', project, search:'snapshot', destination:path.join(root, 'reports', 'history.json')};
  const result = await historyRequest(request);
  assert.equal(result.path, request.destination);
  assert.equal(JSON.parse(fs.readFileSync(result.path,'utf8'))[0].action,'创建 Git 快照');
  await assert.rejects(historyRequest(request), /EEXIST/);
  await assert.rejects(historyRequest({...request,destination:path.join(project,'export.json')}), /宿主项目/);
  assert.deepEqual(fs.readdirSync(project),[]);
});

test('an explicitly invalid project scope cannot start an export', async () => {
  for (const flags of [['--project'], ['--project', ' '], ['--project='], ['--project', '--json']]) {
    await assert.rejects(runHistoryCli(['export-file', ...flags]), /--project/);
  }
});

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { FEISHU_PLUGIN_ID, PluginMarket } from '../src/plugins/market.js';
import { ShadowWorkspace } from '../src/workspace/shadow-workspace.js';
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
  let expectedToken = 'fixture-token';
  t.mock.method(globalThis, 'fetch', async (url: URL, options: RequestInit) => {
    assert.equal(url.origin, 'https://open.feishu.cn');
    assert.equal(new Headers(options.headers).get('authorization'), 'Bearer ' + expectedToken);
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
  const project = path.join(home, 'project');
  fs.mkdirSync(project);
  const ctx = projectContext(project);
  const market = new PluginMarket(new ShadowWorkspace(project));
  const configured = await market.command({ command: 'plugin_config_set', id: FEISHU_PLUGIN_ID,
    key: 'FEISHU_USER_TOKEN', value: 'scoped-fixture-token' });
  assert.equal(configured.ok, true);
  await writeTrackedRecord(ctx, 'https://test.feishu.cn/base/appA?table=tblA', 'delete', { id: 'first', confirm: true });
  assert.equal(rows.length, 0);
  expectedToken = 'scoped-fixture-token';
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
  assert.ok(listHistory(ctx).some(row => row.parent === id && row.project === ctx.project));
  const exported = await historyRequest({ action: 'export-file', search: '飞书', project });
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
  await assert.rejects(cliWorkspaces(['remove', 'missing', '--yes']), /不存在/);
  assert.equal(fs.existsSync(path.join(config, 'workspaces.json')), false);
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

test('a truncated history record preserves healthy filtered results and marks exported coverage', async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-partial-history-'));
  t.after(() => fs.rmSync(home, {recursive:true, force:true}));
  t.mock.method(os, 'homedir', () => home);
  const project = path.join(home, 'A');
  fs.mkdirSync(project);
  const ctx = projectContext(project);
  await traceOperation(ctx, '测试', 'A', () => true);
  const broken = path.join(home, '.config', 'quiteer-loom', 'operation-history', 'broken.json');
  fs.writeFileSync(broken, '{');
  for (const action of ['list', 'export', 'export-file']) {
    const reply = await historyRequest({ action, project });
    const data = action === 'export-file' ? JSON.parse(fs.readFileSync(reply.path, 'utf8')) : reply;
    assert.equal(data.incomplete, true);
    assert.deepEqual(data.unreadable, ['broken.json']);
    assert.deepEqual(data.items.map((row: {target:string}) => row.target), ['A']);
  }
  assert.equal(fs.readFileSync(broken, 'utf8'), '{');
});

test('listing legacy workspace links checks every source file before any migration', async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-migrate-links-'));
  t.after(() => fs.rmSync(home, {recursive:true, force:true}));
  t.mock.method(os, 'homedir', () => home);
  const registry = path.join(home, '.config', 'quiteer-loom', 'workspaces.json');
  fs.mkdirSync(path.dirname(registry), {recursive:true});
  const entries = ['a', 'b'].map(id => ({id, name:id, path:path.join(home,id), sources:[{alias:id}]}));
  fs.writeFileSync(registry, JSON.stringify(entries));
  const [first, second] = entries.map(ws => path.join(new ShadowWorkspace(ws.path).paths.rootDir, 'sources.json'));
  fs.mkdirSync(path.dirname(second), {recursive:true});
  fs.writeFileSync(second, '{');
  await assert.rejects(cliWorkspaces(['list']), /读取/);
  assert.equal(fs.existsSync(first), false);
  assert.equal(fs.readFileSync(second, 'utf8'), '{');
  fs.writeFileSync(second, '[]');
  await cliWorkspaces(['list']);
  assert.deepEqual(JSON.parse(fs.readFileSync(first, 'utf8')), entries[0].sources);
});

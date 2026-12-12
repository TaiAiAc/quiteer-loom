import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ShadowToolchainDaemon } from '../src/daemon/daemon.js';
import { createShadowMcpServer } from '../src/mcp/server.js';
import { getTaskPacket, listTaskPackets, manageTaskVersion } from '../src/tools/task-packet.js';
import { ShadowWorkspace } from '../src/workspace/shadow-workspace.js';
import { getLarkCliStatus, larkRequest, loginWithLarkCli, logoutLarkCli, verificationLink } from '../../plugins/feishu-tables/src/lark-cli-adapter.mjs';
import { tableOperation } from '../../plugins/feishu-tables/src/feishu-client.mjs';
import { materializeTableArchive } from '../../plugins/feishu-tables/src/materializer.mjs';

const baseUrl = 'https://team.feishu.cn/base/appA?table=tblA';
const sheetUrl = 'https://team.feishu.cn/sheets/book?sheet=sheetA';

test('the official CLI uses the personal identity, reads JSON from stdin and unwraps API results', async () => {
  const body = { fields: { 名称: '空格 " 换行\n' } };
  const result = await larkRequest('POST', '/open-apis/bitable/v1/apps/appA/tables/tblA/records', { body },
    async (args: string[], options: { input: string }) => {
      assert.deepEqual(args.slice(-4), ['--as', 'user', '--data', '-']);
      assert.deepEqual(JSON.parse(options.input), body);
      return '{"ok":true,"data":{"record":{"record_id":"recA"}}}';
    });
  assert.equal(result.record.record_id, 'recA');
});

test('bot availability never counts as a personal login, and status never installs anything', async () => {
  const state = await getLarkCliStatus(async (args: string[]) => {
    assert.deepEqual(args, ['whoami', '--as', 'user']);
    return JSON.stringify({ identity: 'bot', available: true, appId: 'appA' });
  });
  assert.equal(state.loggedIn, false);
  assert.equal(state.configured, true);
  assert.equal(state.userName, null);
  const absent = await getLarkCliStatus(async () => { throw Object.assign(new Error(), { code: 'cli_missing' }); });
  assert.deepEqual(absent, { loggedIn: false, configured: false, cliInstalled: false });
});

test('fresh binding installs once, streams application and personal QR events before approval, then verifies the user', async () => {
  let installed = false, configured = false, approved = false, installs = 0;
  const events: { stage: string; url?: string; qr?: string }[] = [];
  const run = async (args: string[], options: { cwd?: string; onStderr?: (s: string) => void } = {}) => {
    if (args[0] === 'whoami') {
      assert.deepEqual(args, ['whoami', '--as', 'user']);
      if (!installed || !configured) throw Object.assign(new Error(), { code: installed ? 'not_configured' : 'cli_missing' });
      return JSON.stringify({ identity: 'user', available: approved, appId: 'abc', onBehalfOf: { userName: '测试成员' } });
    }
    if (args[0] === 'config') {
      options.onStderr?.('  https://open.feishu.cn/setup');
      assert.equal(events.at(-1)?.url, 'https://open.feishu.cn/setup');
      configured = true;
      return '';
    }
    if (args[1] === 'qrcode') {
      fs.writeFileSync(path.join(options.cwd!, 'login.png'), 'test image');
      return '';
    }
    if (args.includes('--no-wait')) {
      assert.ok(args.includes('--scope'));
      const scopeIdx = args.indexOf('--scope');
      assert.match(args[scopeIdx + 1], /docx:document:readonly/);
      assert.match(args[scopeIdx + 1], /drive:file:download/);
    for (const scope of ['task:task:read', 'task:task:write', 'task:tasklist:read', 'task:comment:read', 'task:comment:write']) {
      assert.ok(args[scopeIdx + 1].split(' ').includes(scope));
    }
      return JSON.stringify({ verification_url: 'https://accounts.feishu.cn/authorize', device_code: 'private-device-code', expires_in: 600 });
    }
    assert.deepEqual(args, ['auth', 'login', '--device-code', 'private-device-code', '--json']);
    assert.ok(events.some(e => e.stage === 'authorize' && e.qr));
    approved = true;
    return '{}';
  };
  const login = () => loginWithLarkCli({ run, openBrowser: false,
    install: async () => { installed = true; installs++; }, progress: (event: typeof events[number]) => events.push(event) });
  assert.equal((await login()).userName, '测试成员');
  assert.ok(events.some(e => e.stage === 'setup' && e.qr));
  assert.ok(!JSON.stringify(events).includes('private-device-code'));
  await login();
  assert.equal(installs, 1);
  assert.equal(verificationLink('https://open.feishu.cn.example.org/fake'), null);
});

test('failed personal grants remain unbound and expired profiles can be logged out', async () => {
  const run = async (args: string[]) => {
    if (args[0] === 'whoami') return '{"identity":"user","available":false,"appId":"appA","tokenStatus":"expired"}';
    if (args.includes('--no-wait')) return '{"verification_url":"https://open.feishu.cn/grant","device_code":"device"}';
    if (args.includes('qrcode')) throw new Error('image unavailable');
    if (args.includes('--device-code')) throw new Error('授权过期');
    assert.deepEqual(args, ['auth', 'logout', '--json']);
    return '{}';
  };
  await assert.rejects(loginWithLarkCli({ run, openBrowser: false }), /授权过期/);
  assert.equal((await getLarkCliStatus(run)).loggedIn, false);
  await logoutLarkCli(run);
});

test('Bitable resolves wiki links, follows field and record pagination, and sends only confirmed mutations', async () => {
  const calls: { method: string; api: string; body?: unknown }[] = [];
  const request = async (method: string, api: string, args: { params?: Record<string, string>; body?: unknown } = {}) => {
    if (api.endsWith('/get_node')) return { node: { obj_type: 'bitable', obj_token: 'appA' } };
    if (method === 'GET') {
      const fields = api.endsWith('/fields');
      if (!fields) assert.equal(args.params?.view_id, 'viewA');
      const page = Boolean(args.params?.page_token);
      return { items: fields ? [{ field_name: page ? '金额' : '标题', type: page ? 2 : 1 }]
        : [{ record_id: page ? 'recB' : 'recA', fields: { 标题: '条目' } }], has_more: !page, page_token: page ? undefined : 'next' };
    }
    calls.push({ method, api, body: args.body });
    return {};
  };
  const list = await tableOperation(request, 'https://team.feishu.cn/wiki/node?table=tblA&view=viewA', 'list');
  assert.deepEqual(list.fields.map((f: { key: string }) => f.key), ['标题', '金额']);
  assert.deepEqual(list.rows.map((r: { id: string }) => r.id), ['recA', 'recB']);
  const fields = { 标题: '新任务' };
  await tableOperation(request, baseUrl, 'create', { fields });
  await tableOperation(request, baseUrl, 'update', { id: 'recA', fields });
  await assert.rejects(tableOperation(request, baseUrl, 'delete', { id: 'recA' }), /确认/);
  await tableOperation(request, baseUrl, 'delete', { id: 'recA', confirm: true });
  assert.deepEqual(calls.map(c => c.method), ['POST', 'PUT', 'DELETE']);
  assert.deepEqual(calls[1], { method: 'PUT', api: '/open-apis/bitable/v1/apps/appA/tables/tblA/records/recA', body: { fields } });
});

test('Sheets preserves physical row numbers, duplicate headers and unaffected cells, and rejects a moved row', async () => {
  let values: unknown[][] = [['列', '列'], [], ['旧值', 42]];
  const writes: { method: string; api: string; body: any }[] = [];
  const request = async (method: string, api: string, options?: { body: unknown }) => {
    if (api.endsWith('/query')) return { sheets: [{ sheet_id: 'sheetA', title: '工作表', grid_properties: { row_count: 20, column_count: 2 } }] };
    if (method === 'GET') return { valueRange: { values } };
    writes.push({ method, api, body: options?.body });
    return {};
  };
  const list = await tableOperation(request, sheetUrl);
  assert.equal(list.rows[0].id, '3');
  assert.equal(list.rows[0].values.B, 42);
  const sel = { id: '3', stamp: list.rows[0].stamp, tableId: 'sheetA' };
  await tableOperation(request, sheetUrl, 'update', { ...sel, fields: { A: '改' } });
  assert.deepEqual(writes[0].body.valueRanges, [{ range: 'sheetA!A3:A3', values: [['改']] }]);
  await tableOperation(request, sheetUrl, 'delete', { ...sel, confirm: true });
  assert.deepEqual(writes[1].body.dimension, { sheetId: 'sheetA', majorDimension: 'ROWS', startIndex: 3, endIndex: 3 });
  values.unshift([]);
  await assert.rejects(tableOperation(request, sheetUrl, 'delete', { ...sel, confirm: true }), /刷新/);
  assert.equal(writes.length, 2);
  values = [];
  await tableOperation(request, sheetUrl, 'create', { fields: { A: '首条数据' } });
  assert.equal(writes[2].api.split('/').at(-1), 'values_append');
  assert.deepEqual(writes[2].body.valueRange, { range: 'sheetA!A2:A2', values: [['首条数据']] });
});

test('archived revisions retain historical summaries and pinned versions, with stable record IDs; an orphaned archive cannot satisfy a live MCP summary', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'quiteer-feishu-history-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const project = path.join(root, 'project');
  const cache = path.join(root, 'cache');
  fs.mkdirSync(project);
  const workspace = new ShadowWorkspace(project, cache);
  const archive = (names: string[]) => materializeTableArchive({ projectRoot: project, cacheBaseDir: cache, taskId: 'SPRINT',
    sourceUrl: baseUrl, kind: 'bitable', sourceKey: 'table', recordKeys: names.map((_, i) => 'key' + i),
    rows: names.map(name => ({ 标题: name, 状态: '待办', record_id: '同名业务字段' })), columns: ['标题', '状态'], maxVersions: 2 });
  archive(['条目一']);
  manageTaskVersion(workspace, { taskId: 'SPRINT', action: 'pin', version: 1 });
  archive(['更新的条目', '条目二']);
  assert.match(getTaskPacket(workspace, 'SPRINT', 2)!.tableSummary!, /新增 1 条、更新 1 条、移除 0 条/);
  archive(['第三次拉取']);
  archive(['第四次拉取']);
  assert.equal(getTaskPacket(workspace, 'SPRINT', 2), null);
  assert.deepEqual(listTaskPackets(workspace).map(packet => [packet.taskId, packet.currentVersion]), [['SPRINT', 4]]);
  assert.equal(getTaskPacket(workspace, 'SPRINT', 1)!.versions.find(v => v.version === 1)?.pinned, true);
  assert.deepEqual(fs.readdirSync(project), []);

  const daemon = new ShadowToolchainDaemon({ projectRoot: project, cacheBaseDir: cache, enableLint: false, enableTypecheck: false, enableWatcher: false });
  await daemon.start();
  const server = createShadowMcpServer(project, 'unknown', cache);
  const client = new Client({ name: 'summary-test', version: '1' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    await assert.rejects(client.getPrompt({ name: 'summarize_feishu_table', arguments: { taskId: 'SPRINT', version: '1' } }), /没有关联/);
    assert.match(getTaskPacket(workspace, 'SPRINT', 1)!.compactText, /条目一/);
    const refused = await client.callTool({ name: 'manage_task_version', arguments: { taskId: 'SPRINT', action: 'delete', version: 1 } });
    assert.equal(refused.isError, true);
    assert.ok(getTaskPacket(workspace, 'SPRINT', 1));
  } finally {
    await client.close();
    await server.close();
    await daemon.stop();
  }
});

test('pruning a flat legacy revision and retrying a busy archive preserve the new revision', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'quiteer-feishu-legacy-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const project = path.join(root, 'project');
  fs.mkdirSync(project);
  const cache = path.join(root, 'cache');
  const workspace = new ShadowWorkspace(project, cache);
  const legacy = path.join(workspace.paths.rootDir, 'tasks', 'OLD');
  fs.mkdirSync(legacy, { recursive: true });
  fs.writeFileSync(path.join(legacy, 'task.md'), '历史扁平版本');
  const pull = () => materializeTableArchive({ projectRoot: project, cacheBaseDir: cache,
    taskId: 'OLD', sourceUrl: baseUrl, rows: [], kind: 'bitable', maxVersions: 2 });
  assert.equal(pull().version, 2);
  const task = path.join(workspace.paths.rootDir, 'plugins/quiteer-plugin-feishu-tables/tasks/OLD');
  const index = path.join(task, 'index.json');
  const before = fs.readFileSync(index, 'utf8');
  fs.mkdirSync(task + '.lock');
  assert.throws(pull, /稍后重新拉取/);
  assert.equal(fs.readFileSync(index, 'utf8'), before);
  fs.rmdirSync(task + '.lock');
  assert.deepEqual(manageTaskVersion(workspace, { taskId: 'OLD', action: 'prune', maxVersions: 1 }).removedVersions, [1]);
  assert.equal(fs.existsSync(path.join(task, 'task.md')), false);
  assert.equal(getTaskPacket(workspace, 'OLD')?.version, 2);
  assert.equal(pull().version, 3);
});

test('Feishu wiki docx/doc resolves links, inlines markdown attachments, falls back to raw_content, lists child nodes, and guards writes', async () => {
  const request = async (method: string, api: string, args: { params?: Record<string, string>; output?: string; cwd?: string } = {}) => {
    if (api.endsWith('/get_node')) {
      return { node: { obj_type: 'docx', obj_token: 'docObjA', space_id: 'spcA', has_child: true, title: 'IM 系统提示' } };
    }
    if (api === '/open-apis/docs_ai/v1/documents/wikiNodeA/fetch' && method === 'POST') {
      return {
        document: {
          content: '# IM 系统提示\n\n<figure view-type="Preview"><source name="notice.md" mime="text/markdown" size="128" token="tokMdA"/></figure>',
        },
      };
    }
    if (api === '/open-apis/drive/v1/medias/tokMdA/download' && args.output && args.cwd) {
      fs.writeFileSync(path.join(args.cwd, args.output), '## 附件协议正文\n自定义 `oa_system_notice` 协议。');
      return;
    }
    if (api === '/open-apis/wiki/v2/spaces/spcA/nodes') {
      assert.equal(args.params?.parent_node_token, 'wikiNodeA');
      return { items: [{ node_token: 'childNode1', title: '子规范', obj_type: 'docx', has_child: false }], has_more: false };
    }
    throw new Error(`unexpected api: ${method} ${api}`);
  };
  const doc = await tableOperation(request, 'https://team.feishu.cn/wiki/wikiNodeA', 'list');
  assert.equal(doc.kind, 'docx');
  assert.equal(doc.title, 'IM 系统提示');
  assert.match(doc.content, /### 附件正文：notice\.md/);
  assert.match(doc.content, /oa_system_notice/);
  assert.equal(doc.attachments.length, 1);
  assert.equal(doc.attachments[0].inlined, true);
  assert.deepEqual(doc.children.map((c: { nodeToken: string }) => c.nodeToken), ['childNode1']);
  await assert.rejects(tableOperation(request, 'https://team.feishu.cn/wiki/wikiNodeA', 'create', { fields: { a: 1 } }), /仅支持读取和归档/);

  const fallbackRequest = async (_method: string, api: string) => {
    if (api.includes('/docs_ai/')) throw new Error('docs_ai unavailable');
    if (api === '/open-apis/docx/v1/documents/docDirect1/raw_content') return { content: '第一行正文\n第二行正文' };
    if (api === '/open-apis/docx/v1/documents/docDirect1') return { document: { title: '直链云文档' } };
    throw new Error(`unexpected fallback api: ${api}`);
  };
  const direct = await tableOperation(fallbackRequest, 'https://team.feishu.cn/docx/docDirect1', 'list');
  assert.equal(direct.kind, 'docx');
  assert.equal(direct.title, '直链云文档');
  assert.match(direct.content, /第一行正文/);
});

test('document archives distinguish missing and empty content and discard partial Markdown', async () => {
  const url = 'https://team.feishu.cn/docx/docX';
  await assert.rejects(tableOperation(async () => ({}), url, 'list'), /缺少正文字段/);
  const doc = await tableOperation(async (_method: string, api: string) =>
    api.includes('/docs_ai/') ? { document: { content: 'partial' }, has_more: true } : { content: 'complete' }, url, 'list');
  assert.equal(doc.content, 'complete');
  const empty = await tableOperation(async () => ({ document: { content: '' } }), url, 'list');
  assert.equal(empty.content, '');
});

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer, type RequestListener } from 'node:http';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test, { type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ShadowToolchainDaemon } from '../src/daemon/daemon.js';
import type { TelemetrySnapshot } from '@shadow/protocol';
import { IpcClient } from '../src/ipc/client.js';
import { saveConfiguredSource, deleteConfiguredSource } from '../src/tools/sources-registry.js';
import { getTaskPacket } from '../src/tools/task-packet.js';

async function fixture(t: TestContext, Daemon = ShadowToolchainDaemon, packaged?: string) {
  if (packaged) Daemon = (await import(pathToFileURL(path.join(packaged, 'dist/daemon/daemon.js')).href)).ShadowToolchainDaemon;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-live-'));
  const project = path.join(root, 'project');
  fs.mkdirSync(project);
  const cache = path.join(root, 'cache');
  const daemon = new Daemon({ projectRoot: project, cacheBaseDir: cache,
    enableWatcher: false, enableLint: false, enableTypecheck: false });
  const client = new Client({ name: 'live-query-test', version: '1' });
  t.after(async () => {
    try { await client.close(); }
    finally {
      try { await daemon.stop(); }
      finally { fs.rmSync(root, { recursive: true, force: true }); }
    }
  });
  await daemon.start();
  const entry = packaged ? [path.join(packaged, 'dist/mcp/server.js')] :
    ['--import', 'tsx', fileURLToPath(new URL('../src/mcp/server.ts', import.meta.url))];
  await client.connect(new StdioClientTransport({
    command: packaged ? path.join(packaged, 'bin/node') : process.execPath,
    args: [...entry, '--project', project],
    env: { SHADOW_TOOLCHAIN_CACHE_DIR: cache } }));
  const ipc = new IpcClient(daemon.workspace.paths.socketPath);
  return { root, project, client, ipc, ws: daemon.workspace };
}

test('Antigravity pull telemetry preserves explicit, legacy and handshake identity per stdio session', async t => {
  const { project, ws, ipc } = await fixture(t);
  const api = createServer((_req, res) => { res.setHeader('Content-Type', 'text/plain'); res.end('billing reference'); });
  await new Promise<void>(resolve => api.listen(0, '127.0.0.1', resolve));
  t.after(() => { api.closeAllConnections(); api.close(); });
  const addr = api.address();
  assert.ok(addr && typeof addr === 'object');
  saveConfiguredSource(ws, { alias: 'billing', label: 'Billing', kind: 'api-doc',
    releaseVersion: '1', url: 'http://127.0.0.1:' + addr.port + '/', pluginId: 'builtin-document' });
  const script = fileURLToPath(new URL('../src/mcp/server.ts', import.meta.url));
  const plugin = JSON.parse(fs.readFileSync(new URL('../../../plugins/antigravity/mcp_config.json', import.meta.url), 'utf8'));
  const cases = [
    { name: 'generic-client', args: plugin.mcpServers['shadow-toolchain'].args, expected: 'antigravity' },
    { name: 'generic-client', legacy: 'antigravity', expected: 'antigravity' },
    { name: 'Antigravity', expected: 'antigravity' },
    { name: 'Antigravity', args: ['--agent', 'codex'], legacy: 'antigravity', expected: 'codex' },
    { name: 'Antigravity', agent: 'codex', legacy: 'antigravity', expected: 'codex' },
    { name: 'generic-client', expected: 'unknown' },
  ];
  for (const entry of cases) {
    const client = new Client({ name: entry.name, version: '1' });
    try {
      await client.connect(new StdioClientTransport({ command: process.execPath,
        args: ['--import', 'tsx', script, '--project', project, ...(entry.args ?? [])],
        env: { SHADOW_TOOLCHAIN_CACHE_DIR: path.dirname(ws.paths.rootDir), SHADOW_AGENT: entry.agent ?? '', SHADOW_CALLER: entry.legacy ?? '' } }));
      const result = await client.callTool({ name: 'pull_source', arguments: { query: 'billing' } });
      assert.match(JSON.stringify(result.content), /billing reference/);
      const stats = await ipc.call<TelemetrySnapshot>('get_telemetry', {});
      assert.equal(stats.recentEvents[0].tool, 'pull_source');
      assert.equal(stats.recentEvents[0].caller, entry.expected);
    } finally { await client.close(); }
  }
  const stats = await ipc.call<TelemetrySnapshot>('get_telemetry', {});
  assert.deepEqual(stats.byCaller, { antigravity: 3, codex: 2, unknown: 1 });
});

test('same MCP session discovers edits, refreshes the remote document on every path, and fails closed', async t => {
  const { client, ipc, ws, project } = await fixture(t);
  let body = '远端第一版', hits = 0, status = 200;
  const server = createServer((request, response) => {
    ++hits;
    assert.match(String(request.headers['cache-control']), /no-cache/);
    response.writeHead(status, { 'Content-Type': 'text/plain', 'Cache-Control': 'public, max-age=86400' });
    response.end(body);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const addr = server.address(); assert.ok(addr && typeof addr === 'object');
  assert.match(client.getInstructions()!, /every relevant turn/);
  const description = async () => (await client.listTools()).tools.find(x => x.name === 'pull_source')!.description!;
  assert.match(await description(), /尚未登记/);
  const source = { alias: 'billing-api', label: '开票文档', kind: 'api-doc' as const, releaseVersion: 'v1',
    url: 'http://127.0.0.1:' + addr.port + '/doc', purpose: '发票规则', pluginId: 'builtin-document' };
  saveConfiguredSource(ws, source);
  await waitFor(async () => (await description()).includes('开票文档'));
  assert.match(await description(), /发票规则/);
  assert.doesNotMatch(await description(), /127\.0\.0\.1/);
  const ask = async (prompt: string, sessionId: string) =>
    (await ipc.call<{ compactText: string }>('source_prompt_context', { prompt, sessionId, caller: 'codex' })).compactText;
  assert.match(await ask('查一下接口文档', 's1'), /本次读取.*billing-api[\s\S]*远端第一版/);
  body = '远端第二版';
  assert.equal(await ask('再查一次', 's2'), '');
  assert.match(await ask('再查一次', 's1'), /远端第二版/);
  assert.equal(await ask('不要查接口文档', 's1'), '');
  assert.equal(await ask('编译代码', 's1'), '');
  assert.equal(hits, 2);
  const pull = () => client.callTool({ name: 'pull_source', arguments: { query: '查一下接口文档' } });
  assert.match(JSON.stringify((await pull()).content), /远端第二版/);
  body = '远端第三版';
  const packet = await client.callTool({ name: 'get_task_packet', arguments: { taskId: 'BILLING-API', version: 1 } });
  assert.match(JSON.stringify(packet.content), /远端第三版/);
  assert.equal(hits, 4);
  status = 503;
  const failed = await pull();
  assert.equal(failed.isError, true);
  assert.match(JSON.stringify(failed.content), /503/);
  assert.doesNotMatch(JSON.stringify(failed.content), /远端第/);
  deleteConfiguredSource(ws, source.alias);
  await waitFor(async () => (await description()).includes('尚未登记'));
  assert.equal((await pull()).isError, true);
  assert.equal(hits, 5);
  assert.deepEqual(fs.readdirSync(project), []);
});

async function waitFor(condition: () => Promise<boolean>) {
  for (let n = 0; n < 60; n++) {
    if (await condition()) return;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.fail('MCP tool catalog did not reflect registry changes');
}

test('registered URLs in sentences keep query parameters and prefer literal punctuation', async t => {
  const { client, ipc, ws } = await fixture(t);
  const requests: string[] = [];
  const server = createServer((req, res) => { requests.push(req.url!); res.setHeader('Content-Type', 'text/plain'); res.end('current document ' + requests.length); });
  await new Promise<void>(ready => server.listen(0, '127.0.0.1', ready));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const addr = server.address(); assert.ok(addr && typeof addr === 'object');
  const url = 'http://127.0.0.1:' + addr.port + '/A?lang=en';
  const source = { alias: 'doc', label: 'document', kind: 'api-doc' as const, releaseVersion: 'v1', url, pluginId: 'builtin-document' };
  saveConfiguredSource(ws, source);
  for (const suffix of ['?', '.', '？']) {
    const prompt = 'Read ' + url + suffix;
    await ipc.call('source_prompt_context', { prompt, caller: 'codex', sessionId: 'punct' });
    const pull = await client.callTool({ name: 'pull_source', arguments: { query: prompt } });
    assert.match(JSON.stringify(pull.content), /current document/);
  }
  assert.deepEqual(requests, Array(6).fill('/A?lang=en'));
  saveConfiguredSource(ws, { ...source, alias: 'literal', url: url + '.' });
  await ipc.call('source_prompt_context', { prompt: 'Read ' + url + '.', caller: 'codex', sessionId: 'literal' });
  assert.equal(requests.at(-1), '/A?lang=en.');
  const unknown = await client.callTool({ name: 'pull_source', arguments: { query: 'Read ' + url + 'x.' } });
  assert.equal(unknown.isError, true);
  assert.equal(requests.length, 7);
});

async function feishuFixture(t: TestContext, handler: RequestListener, Daemon = ShadowToolchainDaemon) {
  const fixtureState = await fixture(t, Daemon);
  const { ws, root } = fixtureState;
  const server = createServer(handler);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const addr = server.address(); assert.ok(addr && typeof addr === 'object');
  let env: Record<string, string> = { HOME: root, USERPROFILE: root, PATH: root };
  if (Daemon === ShadowToolchainDaemon) {
    const send = globalThis.fetch;
    t.mock.method(globalThis, 'fetch', (input: string | URL, init?: RequestInit) => {
      const url = new URL(input);
      assert.equal(url.origin, 'https://open.feishu.cn');
      assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer test-only-token');
      return send('http://127.0.0.1:' + addr.port + url.pathname + url.search, init);
    });
  } else {
    // The released daemon still launches the legacy plugin as a separate process.
    const preload = path.join(root, 'fixture.mjs');
    fs.writeFileSync(preload, `const send = globalThis.fetch;
      globalThis.fetch = (input, init) => {
        const url = new URL(input);
        if (url.origin !== 'https://open.feishu.cn') throw Error('unexpected fixture origin');
        return send('http://127.0.0.1:${addr.port}' + url.pathname + url.search, init);
      };`);
    const secrets = path.join(root, '.config/quiteer-loom/secrets/feishu-session.json');
    fs.mkdirSync(path.dirname(secrets), { recursive: true });
    fs.writeFileSync(secrets, JSON.stringify({ accessToken: 'test-only-token' }));
    env = { ...env, NODE_OPTIONS: '--import=' + pathToFileURL(preload).href };
  }
  for (const [key, value] of Object.entries(env)) {
    const old = process.env[key]; process.env[key] = value;
    t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
  }
  if (Daemon === ShadowToolchainDaemon) {
    const configured = await fixtureState.ipc.call<any>('plugin_command', { command: 'plugin_config_set',
      id: 'quiteer-plugin-feishu-tables', key: 'FEISHU_USER_TOKEN', value: 'test-only-token' });
    assert.deepEqual(configured.result.values.FEISHU_USER_TOKEN, '********');
  }
  saveConfiguredSource(ws, { alias: 'bugs', label: '缺陷表', kind: 'feishu-table', taskId: 'SPRINT', releaseVersion: 'v1',
    url: 'https://team.feishu.cn/base/appDemo?table=tblDemo', pluginId: 'quiteer-plugin-feishu-tables' });
  return fixtureState;
}

test('Feishu workspace tasks and tables share plugin enablement and the invocation stream', async t => {
  const requests: string[] = [];
  const { ipc } = await feishuFixture(t, (req, res) => {
    requests.push(req.url!);
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ code: 0, data: { items: [], has_more: false } }));
  });
  const id = 'quiteer-plugin-feishu-tables';
  const pluginCommand = (command: string) => ipc.call<any>('plugin_command', { command, id });
  const listTasks = () => ipc.call<any>('list_feishu_tasks', { caller: 'codex' }, 10_000);
  const listTable = () => ipc.call<any>('feishu_table_command', {
    action: 'list', caller: 'desktop', args: ['--url', 'https://team.feishu.cn/base/appDemo?table=tblDemo'],
  }, 10_000);
  assert.equal((await pluginCommand('plugin_disable')).result.status, 'disabled');
  assert.equal((await listTasks()).error.code, 'PLUGIN_DISABLED');
  assert.equal((await listTable()).code, 'PLUGIN_DISABLED');
  assert.deepEqual(requests, []);
  assert.equal((await pluginCommand('plugin_enable')).result.status, 'idle');
  assert.deepEqual(await listTasks(), { ok: true, data: { tasks: [] } });
  assert.equal((await listTable()).ok, true);
  assert.ok(requests.some(url => url.startsWith('/open-apis/task/v2/tasks')));
  assert.ok(requests.some(url => url.includes('/bitable/')));
  assert.deepEqual((await pluginCommand('plugin_status')).result.recentInvocations.map((call: any) => [call.toolName, call.status]), [
    ['list_feishu_tasks', 'blocked'], ['feishu_list', 'blocked'],
    ['list_feishu_tasks', 'success'], ['feishu_list', 'success'],
  ]);
});

test('workspace Task v2 fetches details and sends plain text comments with the scoped token', async t => {
  const task = { guid: 'task-1', summary: '测试任务' };
  const content = '进度更新\n第二行 🚀';
  const writes: unknown[] = [];
  const { ipc } = await feishuFixture(t, async (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    const route = req.url!.split('?')[0];
    if (route.endsWith('/tasks/task-1')) return res.end(JSON.stringify({ code: 0, data: { task } }));
    if (req.method === 'GET') return res.end(JSON.stringify({ code: 0, data: { items: [], has_more: false } }));
    assert.equal(route, '/open-apis/task/v2/comments');
    let body = '';
    for await (const chunk of req) body += chunk;
    writes.push(JSON.parse(body));
    res.end(JSON.stringify({ code: 0, data: { comment: { id: 'comment-1', content } } }));
  });
  assert.deepEqual((await ipc.call<any>('get_feishu_task', { task_guid: task.guid })).data, { task, comments: [] });
  const reported = await ipc.call<any>('report_feishu_task', { task_guid: task.guid, comment: content });
  assert.equal(reported.ok, true);
  assert.deepEqual(writes, [{ resource_type: 'task', resource_id: task.guid, content }]);
});

async function verifyFeishuPulls(t: TestContext, Daemon = ShadowToolchainDaemon) {
  let remote = 'first-remote', hits = 0, failing = false;
  const { client, ws, ipc } = await feishuFixture(t, (req, res) => {
    const records = req.url?.includes('/records');
    if (records) hits++;
    res.writeHead(failing ? 503 : 200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ code: 0, data: { has_more: false, items: records
      ? [{ record_id: 'recDemo', fields: { title: remote } }] : [{ field_name: 'title', type: 1 }] } }));
  }, Daemon);
  const pull = await client.callTool({ name: 'pull_source', arguments: { query: '查一下飞书' } });
  assert.match(JSON.stringify(pull.content), /first-remote/);
  remote = 'second-remote';
  const summary = await client.getPrompt({ name: 'summarize_feishu_table', arguments: { taskId: 'SPRINT', version: '1' } });
  assert.match(JSON.stringify(summary.messages), /second-remote/);
  assert.doesNotMatch(JSON.stringify(summary.messages), /first-remote/);
  remote = 'third-remote';
  const read = () => client.callTool({ name: 'get_task_packet', arguments: { taskId: 'SPRINT', version: 1 } });
  assert.match(JSON.stringify((await read()).content), /third-remote/);
  assert.equal(hits, 3);
  failing = true;
  const failed = await read();
  assert.equal(failed.isError, true);
  assert.doesNotMatch(JSON.stringify(failed.content), /third-remote/);
  assert.match(getTaskPacket(ws, 'SPRINT')!.compactText, /third-remote/);
  assert.equal(hits, 4);
  if (Daemon === ShadowToolchainDaemon) {
    const id = 'quiteer-plugin-feishu-tables';
    const wsClient = (command: string) => ipc.call<any>('plugin_command', { command, id });
    const status = await wsClient('plugin_status');
    const state = status.result.plugins.find((item: any) => item.id === id);
    assert.equal(state.cachePath, path.join(ws.paths.rootDir, 'plugins', 'quiteer-plugin-feishu-tables'));
    assert.ok(state.cacheBytes > 0);
    assert.equal((await wsClient('plugin_cache_clear')).result.cacheBytes, 0);
    assert.equal(getTaskPacket(ws, 'SPRINT'), null);
    const config = await wsClient('plugin_config_get');
    assert.equal(config.result.values.FEISHU_USER_TOKEN, '********');
  } else {
    saveConfiguredSource(ws, { alias: 'orders', label: '订单接口', kind: 'api-doc',
      url: 'https://example.invalid', pluginId: 'builtin-document', releaseVersion: 'v1' });
    const unsupported = await client.callTool({ name: 'pull_source', arguments: { query: 'orders' } });
    assert.equal(unsupported.isError, true);
    assert.match(JSON.stringify(unsupported.content), /守护进程 PID/);
    assert.equal(hits, 4);
  }
}

test('Feishu summary, task and pull each fetch the remote records; an outage preserves only the desktop archive', verifyFeishuPulls);

test('new MCP reads live Feishu records with the released v0.3.0 daemon', {
  skip: !process.env.LOOM_TEST_LEGACY_DAEMON && 'CI supplies the released daemon source',
}, async t => {
  const legacy = await import(pathToFileURL(process.env.LOOM_TEST_LEGACY_DAEMON!).href);
  await verifyFeishuPulls(t, legacy.ShadowToolchainDaemon);
});

test('MCP waits for slow report-back and sends one Bitable batch, surfacing API errors and missing receipts', async t => {
  const writes: string[] = [];
  const rows = [{ record_id: 'recA', fields: { 进度: '待修', 说明: '' } }, { record_id: 'recB', fields: { 进度: '待修', 说明: '' } }];
  let rejectWrite = false, omitReceipt = false;
  let pendingReceipt: Promise<void> | undefined;
  const { client, ws, ipc } = await feishuFixture(t, async (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    const api = req.url!.split('?')[0];
    if (req.method === 'GET') {
      const items = api.endsWith('/fields') ? ['进度', '说明'].map(field_name => ({ field_name, type: 1 })) : rows;
      res.end(JSON.stringify({ code: 0, data: { items, has_more: false } }));
      return;
    }
    writes.push(req.method + ' ' + api);
    if (rejectWrite) { res.end(JSON.stringify({ code: 1254061, msg: 'NumberFieldConvFail' })); return; }
    let body = '';
    for await (const chunk of req) body += chunk;
    const input = JSON.parse(body);
    const records = input.records ?? [{ record_id: 'recA', fields: input.fields }];
    for (const rec of records) Object.assign(rows.find(row => row.record_id === rec.record_id)!.fields, rec.fields);
    if (req.method === 'PUT') await delay(2200);
    if (pendingReceipt) await pendingReceipt;
    res.end(JSON.stringify({ code: 0, data: { records: omitReceipt ? records.slice(1) : records, record: records[0] } }));
  });
  const fields = { query: 'bugs', statusField: '进度', noteField: '说明' };
  const report = (args: Record<string, unknown>) => client.callTool({ name: 'report_back_source', arguments: { ...fields, ...args } });
  const single = await report({ recordId: 'recA', status: '复测' });
  assert.ok(!single.isError, JSON.stringify(single.content));
  assert.equal(rows[0].fields.进度, '复测');
  const records = [{ recordId: 'recA', note: '已修复\n顶栏' }, { recordId: 'recB', status: '待验证' }];
  const result = await report({ records });
  assert.ok(!result.isError, JSON.stringify(result.content));
  assert.match(JSON.stringify(result.content), /2 条记录.*recA, recB/);
  assert.deepEqual(rows.map(row => row.fields), [{ 进度: '复测', 说明: '已修复\n顶栏' }, { 进度: '待验证', 说明: '' }]);
  const base = '/open-apis/bitable/v1/apps/appDemo/tables/tblDemo/records';
  assert.deepEqual(writes, ['PUT ' + base + '/recA', 'POST ' + base + '/batch_update']);
  const journal = path.join(path.dirname(ws.paths.rootDir), 'operation-history');
  const entries = fs.readdirSync(journal).map(f => JSON.parse(fs.readFileSync(path.join(journal, f), 'utf8')));
  assert.ok(entries.some(e => e.remote?.recordId === 'recB' && e.remote?.undo === 'update' && e.remote.previous.进度 === '待修'));

  for (const invalid of [{ records: [] }, { records: [records[0], records[0]] }, { records: [{ recordId: 'recA' }] },
    { recordId: 'recA', records }, { records, status: '复测' }]) assert.equal((await report(invalid)).isError, true);
  assert.equal(writes.length, 2);
  rejectWrite = true;
  const failure = await report({ records });
  assert.equal(failure.isError, true);
  assert.match(JSON.stringify(failure.content), /飞书 API.*1254061.*NumberFieldConvFail/);
  assert.doesNotMatch(JSON.stringify(failure.content), /IPC request|--url/);
  rejectWrite = false;
  omitReceipt = true;
  const partial = await report({ records });
  assert.equal(partial.isError, true);
  assert.match(JSON.stringify(partial.content), /缺少记录 recA.*核对/);
  assert.equal(writes.length, 4);

  // Simulate a caller with a shorter deadline while the plugin still owns the write.
  omitReceipt = false;
  const previousEntries = new Set(fs.readdirSync(journal));
  let releaseReceipt!: () => void;
  pendingReceipt = new Promise<void>(resolve => { releaseReceipt = resolve; });
  try {
    await assert.rejects(ipc.call('report_back_source', { ...fields, records }, 5), /IPC request.*timed out.*回填结果未知/);
  } finally {
    releaseReceipt();
  }
  await waitFor(async () => fs.readdirSync(journal).filter(f => f.endsWith('.json') && !previousEntries.has(f))
    .filter(f => JSON.parse(fs.readFileSync(path.join(journal, f), 'utf8')).status === 'success').length === 2);
  assert.equal(writes.length, 5);
});

test('routing honors names, business purpose, ambiguous providers and negative requests', async () => {
  const { promptSource } = await import('../src/tools/source-awareness.js');
  const api = { alias: 'invoices', label: '开票规则', kind: 'scenario' as const,
    purpose: '查询企业抬头和发票税率', pluginId: 'builtin-document', releaseVersion: 'v1', url: 'https://example.invalid' };
  const docs = { ...api, alias: 'orders-api', kind: 'api-doc' as const, label: '订单 API', purpose: '订单详情' };
  const { selectLiveSource } = await import('../src/tools/sources-registry.js');
  const feishu = { ...api, alias: 'reimburse', label: '报销清单', kind: 'feishu-table' as const };
  for (const label of ['工程 Wiki', '工程知识库', '工程云文档']) {
    const handbook = { ...api, kind: 'custom' as const, alias: 'eng-handbook', label };
    assert.equal(selectLiveSource([handbook, feishu], '查一下 ' + label).alias, handbook.alias);
    assert.equal(selectLiveSource([handbook, feishu], '查一下飞书知识库').alias, feishu.alias);
  }
  const payments = { ...docs, alias: 'pay-api', label: '支付 API' };
  assert.equal(promptSource([api, docs], '企业发票要填什么抬头')?.alias, 'invoices');
  assert.equal(promptSource([api, docs], '查一下 orders-api')?.alias, 'orders-api');
  assert.equal(promptSource([api, docs], '写个冒泡排序'), undefined);
  assert.equal(promptSource([api, docs], '不用查接口文档'), undefined);
  assert.throws(() => promptSource([docs, payments], '查一下接口文档'), /确认.*orders-api.*pay-api/);
});

test('external plugin exit zero, replayed receipt and old revision cannot promote an old archive', async t => {
  const { client, root, ws } = await fixture(t);
  let clock = Date.now();
  t.mock.method(Date, 'now', () => clock);
  const home = path.join(root, 'private');
  const id = 'quiteer-plugin-fixture';
  const plugin = path.join(home, '.config', 'quiteer-loom', 'plugins', id);
  fs.mkdirSync(plugin, { recursive: true });
  fs.writeFileSync(path.join(plugin, 'plugin.json'), JSON.stringify({ entry: 'pull.mjs' }));
  for (const key of ['HOME', 'USERPROFILE']) {
    const old = process.env[key]; process.env[key] = home;
    t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
  }
  saveConfiguredSource(ws, { alias: 'ui', label: '设计稿', kind: 'lanhu', releaseVersion: 'v1',
    taskId: 'DESIGN', url: 'https://example.invalid/ui', pluginId: id });
  const flat = path.join(ws.paths.rootDir, 'tasks', 'DESIGN');
  fs.mkdirSync(flat, { recursive: true });
  fs.writeFileSync(path.join(flat, 'task.md'), 'DO_NOT_REPLAY');
  for (const output of ["'OK'", "JSON.stringify({requestId:'old',taskId:'DESIGN',version:2})",
    "JSON.stringify({requestId:process.env.QUITEER_PULL_REQUEST_ID,taskId:'DESIGN',version:1})",
    "JSON.stringify({requestId:process.env.QUITEER_PULL_REQUEST_ID,taskId:'DESIGN',version:2})"]) {
    clock += 610_000;
    fs.writeFileSync(path.join(plugin, 'pull.mjs'), 'console.log(' + output + ')');
    const result = await client.callTool({ name: 'pull_source', arguments: { query: 'ui', question: '拉取蓝湖' } });
    assert.equal(result.isError, true);
    assert.doesNotMatch(JSON.stringify(result.content), /DO_NOT_REPLAY/);
  }
});

test('legacy pulls reject a packet from a different concurrent revision', async t => {
  const { ws, ipc } = await fixture(t);
  const { readLiveWithDaemon } = await import('../src/mcp/live-source-client.js');
  const health = await ipc.health();
  const source = { alias: 'bugs', kind: 'feishu-table', url: 'https://team.feishu.cn/base/appDemo',
    pluginId: 'quiteer-plugin-feishu-tables', label: 'Bug', releaseVersion: 'v1' };
  const methods: string[] = [];
  t.mock.method(ipc, 'health', async () => ({ ...health, ipcMethods: ['list_sources', 'pull_source'] }));
  t.mock.method(ipc, 'call', async (method: string) => {
    methods.push(method);
    if (method === 'list_sources') return { sources: [source] };
    return { source, pluginStdout: 'OK: 已汇总 1 条记录与 0 张去重截图 -> BUGS [迭代 v1 · 拉取 r1] (保留 1 次拉取)',
      packet: { taskId: 'BUGS', version: 2, compactText: 'another request' } };
  });
  await assert.rejects(readLiveWithDaemon(ipc, ws, { query: 'bugs', caller: 'codex' }), /无法核实本次飞书拉取对应的批次/);
  assert.deepEqual(methods, ['list_sources', 'pull_source']);
});

test('prototype and PRD requests resolve a registered Lanhu source and preserve explicit vendor choice', async () => {
  const { promptSource } = await import('../src/tools/source-awareness.js');
  const { extractLanhuManifestPages, isLanhuAssetRequest, lanhuOriginAllowed } = await import('../src/tools/lanhu-reader.js');
  const source = { alias: 'checkout', label: '交付材料', kind: 'lanhu' as const, releaseVersion: 'v1',
    url: 'https://lanhuapp.com/web/#/prototype', pluginId: 'quiteer-plugin-lanhu' };
  const design = {...source, alias: 'other', kind: 'mastergo' as const};
  for (const q of ['查一下原型文档', '看一下 PRD', '查一下蓝湖原型图']) {
    assert.equal(promptSource([source, design], q)?.alias, 'checkout');
  }
  assert.equal(promptSource([source, design], '看看 MasterGo 原型图')?.alias, 'other');
  assert.equal(promptSource([source], '不用查原型文档'), undefined);
  for (const [host, allowed] of [['axure-file.lanhuapp.com', true], ['lanhuapp.com.example.org', false]] as const) {
    assert.equal(lanhuOriginAllowed(new URL(source.url), new URL('https://' + host)), allowed);
  }
  const sourceUrl = new URL(source.url);
  assert.equal(isLanhuAssetRequest(sourceUrl, new URL('https://lanhu-axure-file.oss-cn-beijing.aliyuncs.com/demo.json'), 'GET'), true);
  assert.equal(isLanhuAssetRequest(sourceUrl, new URL('https://lanhuapp.com/api/dayu/design/project/permission'), 'POST'), true);
  assert.equal(isLanhuAssetRequest(sourceUrl, new URL('https://evil.oss-cn-beijing.aliyuncs.com/demo.json'), 'GET'), false);
  assert.equal(isLanhuAssetRequest(sourceUrl, new URL('https://lanhuapp.com/api/project/delete'), 'POST'), false);
  const parsed = extractLanhuManifestPages({
    sitemap: {
      rootNodes: [{
        pageName: '桌面端',
        url: '',
        children: [{ pageName: '安装页面', url: '安装页面.html' }],
      }],
    },
    pages: {
      '安装页面.html': { html: { sign_md5: 'abc123.html' } },
    },
  }, sourceUrl);
  assert.deepEqual(parsed, [{ title: '桌面端 / 安装页面', url: 'https://axure-file.lanhuapp.com/abc123.html' }]);
});

test('Lanhu stdio returns only the current prototype, selects sitemap pages and fails after access is revoked',
  { skip: !process.env.LOOM_TEST_LANHU_BROWSER }, async t => {
    const { client, ws, ipc, project } = await fixture(t, ShadowToolchainDaemon, process.env.LOOM_TEST_PACKAGED_TOOLCHAIN);
    t.mock.method(os, 'homedir', () => path.dirname(project));
    let clock = Date.now(), totalHits = 0, throttled = false;
    t.mock.method(Date, 'now', () => clock);
    let rule = '三天', denied = false, shellOnly = false, detailHits = 0, passwordInProto = false, ssoRedirect = false;
    const server = createServer((request, response) => {
      totalHits++;
      if (throttled) { response.writeHead(429, {'Retry-After': '3600'}); response.end(); return; }
      if (ssoRedirect && request.url?.startsWith('/web')) {
        response.writeHead(302, { Location: '/sso/#/main/home' });
        response.end();
        return;
      }
      response.setHeader('Content-Type', 'text/html; charset=utf-8');
      if (ssoRedirect && request.url?.startsWith('/sso')) {
        response.end('<html><title>蓝湖 SSO</title><body><div>扫码登录</div><input type="password" /></body></html>');
        return;
      }
      if (denied) { response.writeHead(403); response.end('无权限'); return; }
      if (request.url === '/refund.html') {
        detailHits++;
        const pwd = passwordInProto ? '<input type="password" placeholder="请输入密码" />' : '';
        response.end('<html><title>退款确认</title><body><div id="base"><div class="ax_default">审核期限' +
          rule + pwd + '</div><div style="display:none">未发布的文字</div></div></body></html>');
      } else if (request.url === '/hidden.html') {
        response.end('<html><body><div id="base"><div class="ax_default">隐藏页面内容</div></div></body></html>');
      } else {
        const pages = '<div id="sitemapTree"><a href="/refund.html">退款确认</a></div>';
        const content = request.url === '/home.html'
          ? '<div id="base"><div class="ax_default">首页内容</div></div>'
          : pages + '<iframe hidden src="/hidden.html"></iframe><iframe src="/home.html"></iframe>';
        response.end('<html><title>播放器</title><body>分享 · 返回项目' +
          (shellOnly ? '' : content) + '</body></html>');
      }
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => { server.closeAllConnections(); server.close(); });
    const addr = server.address(); assert.ok(addr && typeof addr === 'object');
    const url = 'http://127.0.0.1:' + addr.port + '/web/#/proto';
    saveConfiguredSource(ws, {alias:'checkout', label:'交付材料', kind:'lanhu',
      pluginId:'quiteer-plugin-lanhu', releaseVersion:'v1', url});
    const pull = async (question: string) => {
      const result = await client.callTool({ name:'pull_source', arguments:{query:'checkout', question} });
      return { error: result.isError, text: JSON.stringify(result.content) };
    };
    for (let i = 0; i < 20; i++) assert.match((await pull('退款确认页的审核期限是多久')).text, /尚无.*快照/);
    assert.equal(totalHits, 0);
    assert.match((await pull('拉取蓝湖页面目录')).text, /退款确认/);
    assert.equal(detailHits, 0);
    clock += 610_000;
    const home = await pull('刷新蓝湖原型');
    assert.match(home.text, /首页内容/);
    assert.doesNotMatch(home.text, /隐藏页面内容/);
    for (const value of ['三天', '五天']) {
      rule = value;
      clock += 610_000;
      const before = totalHits;
      await pull('再看一下原型');
      assert.equal(totalHits, before);
      const [result, desktop] = await Promise.all([
        pull('拉取退款确认页'),
        ipc.call<{compactText:string}>('pull_source', {query:'checkout', question:'退款确认页', refresh:true, caller:'desktop'}, 305_000),
      ]);
      assert.ok(!result.error, result.text);
      assert.match(desktop.compactText, new RegExp('审核期限' + value));
      assert.ok(result.text.includes('审核期限' + value));
      assert.doesNotMatch(result.text, /首页内容|未发布的文字|返回项目/);
      const hits = totalHits;
      assert.match((await pull('拉取退款确认页')).text, /冷却中.*本地快照/);
      for (let n = 0; n < 20; n++) assert.match((await pull('退款审核期限')).text, /本地快照/);
      assert.equal(totalHits, hits);
    }
    assert.equal(detailHits, 2);
    denied = true; clock += 610_000;
    const read = await pull('拉取退款确认页');
    assert.equal(read.error, true);
    assert.doesNotMatch(read.text, /审核期限五天/);
    denied = false; shellOnly = true; clock += 610_000;
    const empty = await pull('拉取蓝湖');
    assert.equal(empty.error, true);
    assert.match(empty.text, /未取得可验证/);
    throttled = true; clock += 610_000;
    assert.match((await pull('刷新蓝湖')).text, /429/);
    clock += 1_800_000;
    const hits = totalHits;
    assert.match((await pull('刷新蓝湖')).text, /冷却中/);
    assert.equal(totalHits, hits);
    throttled = false; shellOnly = false; passwordInProto = true; rule = '七天'; clock += 3_600_000;
    const withPwd = await pull('拉取退款确认页');
    assert.ok(!withPwd.error, withPwd.text);
    assert.match(withPwd.text, /审核期限七天/);
    ssoRedirect = true; clock += 610_000;
    const sso = await pull('拉取蓝湖');
    assert.equal(sso.error, true);
    assert.match(sso.text, /未登录|登录/);
    // Auth errors must not lock the 10-minute cooldown.
    ssoRedirect = false; passwordInProto = false; rule = '九天';
    const immediate = await pull('拉取退款确认页');
    assert.ok(!immediate.error, immediate.text);
    assert.match(immediate.text, /审核期限九天/);
    clock += 610_000;
    const synced = await ipc.call<{ catalog: { pages: Array<{ url: string }> } }>('lanhu_catalog', { alias: 'checkout', action: 'sync' }, 45_000);
    const detail = synced.catalog.pages.find(page => new URL(page.url).pathname === '/refund.html');
    assert.ok(detail);
    const preview = () => ipc.call<{ page: { body: string; screenshotPath: string } }>('lanhu_catalog',
      { alias: 'checkout', action: 'page', pageUrl: detail.url });
    const fetchPage = () => ipc.call('lanhu_catalog', { alias: 'checkout', action: 'refresh', selectedUrls: [detail.url] }, 45_000);
    await fetchPage();
    const { page } = await preview();
    assert.match(page.body, /审核期限九天/);
    assert.ok(page.screenshotPath.startsWith(path.join(ws.paths.rootDir, 'plugins', 'lanhu-design') + path.sep));
    assert.equal(fs.readFileSync(page.screenshotPath).subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    assert.equal((await ipc.call<{compactText:string}>('document_login', {alias:'checkout', action:'status'})).compactText, '未保存登录');
    assert.deepEqual(fs.readdirSync(project), []);
  });

test('Lanhu reader confirms Axure blanks only with intact published page data', {
  skip: !process.env.LOOM_TEST_LANHU_BROWSER,
}, async t => {
  const packaged = process.env.LOOM_TEST_PACKAGED_TOOLCHAIN;
  const { launchDocumentBrowser } = packaged
    ? await import(pathToFileURL(path.join(packaged, 'dist/tools/document-session.js')).href) as typeof import('../src/tools/document-session.js')
    : await import('../src/tools/document-session.js');
  const { readLanhu, readLanhuPagesBatch } = packaged
    ? await import(pathToFileURL(path.join(packaged, 'dist/tools/lanhu-reader.js')).href) as typeof import('../src/tools/lanhu-reader.js')
    : await import('../src/tools/lanhu-reader.js');
  const browser = await launchDocumentBrowser(true);
  t.after(() => browser.close());
  const context = await browser.newContext();
  const newPage = context.newPage.bind(context);
  t.mock.method(context, 'newPage', async () => {
    const page = await newPage();
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      assert.equal(url.origin, 'https://axure-file.lanhuapp.com');
      switch (url.pathname) {
        case '/blank/data.js': return route.fulfill({ status: 200, contentType: 'text/javascript', body: '/* published page data */' });
        case '/broken/data.js': return route.fulfill({ status: 503, body: 'unavailable' });
        case '/blank.html':
        case '/broken.html': {
          const directory = url.pathname.slice(1, -5);
          return route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<html><head><title>Blank</title><script src="/' +
            directory + '/data.js"></script></head><body><div id="base"></div></body></html>' });
        }
        case '/deferred.html': return route.fulfill({ contentType: 'text/html; charset=utf-8',
          body: '<html><head><script data-src="/blank/data.js"></script></head><body><div id="base"></div></body></html>' });
        case '/content.html': return route.fulfill({ contentType: 'text/html; charset=utf-8',
          body: '<html><body><div id="base"><p class="ax_default">有效原型正文</p></div></body></html>' });
        default: return route.fulfill({ status: 404 });
      }
    });
    return page;
  });
  const source = new URL('https://axure-file.lanhuapp.com/blank.html');
  const pages = await readLanhuPagesBatch(context, source, ['blank', 'broken', 'deferred', 'content'].map(title => ({
    title, url: new URL('/' + title + '.html', source).href,
  })), { delayRangeMs: [0, 0] });
  assert.deepEqual(pages.map(page => [page.title, page.body, page.blank]), [
    ['blank', '', true], ['broken', '', undefined], ['deferred', '', undefined], ['content', '有效原型正文', undefined],
  ]);
  assert.match(await readLanhu(context, source, '读取原型'), /已确认空白页（0 字）/);
  await assert.rejects(readLanhu(context, new URL('/broken.html', source), '读取原型'), /页面数据加载失败/);
});

test('ordinary pulls retry HTTP 200 script errors and cache only executed blank pages', {
  skip: !process.env.LOOM_TEST_LANHU_BROWSER,
}, async t => {
  const { launchDocumentBrowser } = await import('../src/tools/document-session.js');
  const { readLanhuPagesBatch } = await import('../src/tools/lanhu-reader.js');
  const { pullLanhuSelectedPages, clearLanhuCooldown, saveLanhuCatalog, readLanhuCachedPage, getLanhuCatalogState } = await import('../src/tools/lanhu-policy.js');
  const browser = await launchDocumentBrowser(true);
  t.after(() => browser.close());
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-axure-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  t.mock.method(os, 'homedir', () => home);
  const projectDir = path.join(home, 'cache');
  const address = 'https://lanhuapp.com/web/#/prototype?docId=test';
  const scripts = new Map([['syntax', 'const = ;'], ['valid', 'window.pageData = {};'], ['runtime', 'throw Error("init")']]);
  const entries = [...scripts.keys()].map(title => ({ title, url: 'https://axure-file.lanhuapp.com/' + title + '.html' }));
  const urls = entries.map(entry => entry.url);
  saveLanhuCatalog(projectDir, address, entries, urls);
  const pulls: string[][] = [];
  const pull = () => pullLanhuSelectedPages(projectDir, address, urls, async (targets, started) => {
    pulls.push(targets.map(target => target.title));
    const context = await browser.newContext();
    const newPage = context.newPage.bind(context);
    t.mock.method(context, 'newPage', async () => {
      const tab = await newPage();
      await tab.route('**/*', route => {
        const pathname = new URL(route.request().url()).pathname;
        const name = pathname.slice(1).split(/[/.]/)[0];
        return pathname.endsWith('/data.js')
          ? route.fulfill({ status: 200, contentType: 'text/javascript', body: scripts.get(name) })
          : route.fulfill({ contentType: 'text/html', body: `<head><script src="/${name}/data.js"></script></head><body><div id="base"></div></body>` });
      });
      return tab;
    });
    const captured = await readLanhuPagesBatch(context, new URL(address), targets, { started, delayRangeMs: [0, 0] });
    await context.close();
    return captured.map(item => ({ ...item, at: Date.now() }));
  });
  assert.equal((await pull()).pulledCount, 1);
  assert.deepEqual(urls.map(url => readLanhuCachedPage(projectDir, address, url)?.blank), [undefined, true, undefined]);
  for (const url of [urls[0], urls[2]]) assert.equal(readLanhuCachedPage(projectDir, address, url), null);
  const failed = () => getLanhuCatalogState(projectDir, address).catalog?.failedPages?.map(item => item.title) ?? [];
  assert.deepEqual(failed(), ['syntax', 'runtime']);
  clearLanhuCooldown(address);
  for (const key of scripts.keys()) scripts.set(key, 'window.pageData = {};');
  assert.equal((await pull()).pulledCount, 2);
  assert.deepEqual(pulls, [['syntax', 'valid', 'runtime'], ['syntax', 'runtime']]);
  assert.deepEqual(failed(), []);
  assert.ok(urls.every(url => readLanhuCachedPage(projectDir, address, url)?.blank));
});

test('Lanhu cooldown survives daemon restart, shares a user slot, and keeps snapshot contents project-private', async t => {
  const { readLanhuSnapshot, retryAfter, requestsLanhuPull, clearLanhuCooldown, LanhuAuthError } = await import('../src/tools/lanhu-policy.js');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-lanhu-policy-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  t.mock.method(os, 'homedir', () => home);
  const one = path.join(home, 'project1'), two = path.join(home, 'project2');
  const url = 'https://lanhuapp.com/web/#/prototype?docId=d1&page=home';
  const url2 = url.replace('home', 'other');
  const at = Date.now();
  assert.equal(retryAfter(undefined, at), at + 1_800_000);
  assert.equal(retryAfter('3600', at), at + 3_600_000);
  const date = new Date(at + 1_200_000).toUTCString();
  assert.equal(retryAfter(date, at), Date.parse(date));
  for (const q of ['不要拉取蓝湖', '如何刷新蓝湖', 'refresh interval?', '再看一下', '蓝湖刷新了吗', '拉取蓝湖需要多久', '拉取蓝湖是什么意思']) {
    assert.equal(requestsLanhuPull(q), false, q);
  }
  let begun!: () => void, done!: () => void;
  const started = new Promise<void>(r => { begun = r; });
  const finish = new Promise<void>(r => { done = r; });
  const never = async () => { throw Error('unexpected network request'); };
  const winner = readLanhuSnapshot(one, url, true, async mark => {
    mark(); begun(); await finish; return '仅项目一可见的正文';
  });
  await started;
  let busy;
  try { busy = await readLanhuSnapshot(two, url2, true, never); }
  finally { done(); }
  await winner;
  assert.match(busy.compactText, /正在进行/);
  assert.match((await readLanhuSnapshot(two, url2, true, never)).compactText, /冷却中/);
  assert.doesNotMatch((await readLanhuSnapshot(two, url, false, never)).compactText, /仅项目一/);
  assert.match((await readLanhuSnapshot(one, url, false, never)).compactText, /仅项目一/);
  const moduleUrl = new URL('../src/tools/lanhu-policy.ts', import.meta.url).href;
  const child = execFileSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', `
    const {readLanhuSnapshot} = await import(process.argv[1]);
    const result = await readLanhuSnapshot(process.argv[2], process.argv[3], true, () => {throw Error('network');});
    console.log(result.compactText);`, moduleUrl, one, url],
    {encoding:'utf8', env:{...process.env, HOME:home, USERPROFILE:home}});
  assert.match(child, /冷却中/);
  assert.match(child, /仅项目一/);
  clearLanhuCooldown(url);
  await assert.rejects(
    readLanhuSnapshot(one, url, true, async mark => { mark(); throw new LanhuAuthError('未登录'); }),
    /未登录/,
  );
  const retried = await readLanhuSnapshot(one, url, true, async mark => { mark(); return '登录后新内容'; });
  assert.match(retried.compactText, /登录后新内容/);
});

test('MCP pull_source resolves Feishu wiki docx via natural query, downloads attachment, and rejects report_back_source', async t => {
  const { client, ws, ipc } = await feishuFixture(t, async (req, res) => {
    const api = req.url!.split('?')[0];
    if (api.endsWith('/get_node')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ code: 0, data: { node: { obj_type: 'docx', obj_token: 'docWikiObj1', title: 'IM 系统提示', has_child: false } } }));
      return;
    }
    if (api === '/open-apis/docs_ai/v1/documents/wikiDocToken1/fetch') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ code: 0, data: { document: { content: '# IM 系统提示\n\n<source name="spec.md" mime="text/markdown" size="64" token="tokSpec1"/>' } } }));
      return;
    }
    if (api === '/open-apis/drive/v1/medias/tokSpec1/download') {
      res.writeHead(200, { 'Content-Type': 'text/markdown' });
      res.end('支持撤回与置顶的系统提示协议正文。');
      return;
    }
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ code: 404, msg: 'not found' }));
  });

  saveConfiguredSource(ws, {
    alias: 'im-notice',
    label: 'IM 系统提示',
    kind: 'feishu-table',
    taskId: 'IM-NOTICE',
    releaseVersion: 'v1',
    url: 'https://team.feishu.cn/wiki/wikiDocToken1',
    pluginId: 'quiteer-plugin-feishu-tables',
  });

  const promptCtx = await ipc.call<{ compactText: string }>('source_prompt_context', {
    prompt: '查一下知识库 IM 系统提示',
    sessionId: 'wiki-session',
    caller: 'codex',
  });
  assert.match(promptCtx.compactText, /支持撤回与置顶的系统提示协议正文/);

  const pulled = await client.callTool({ name: 'pull_source', arguments: { query: '查一下飞书知识库 IM 系统提示' } });
  assert.notEqual(pulled.isError, true);
  assert.match(JSON.stringify(pulled.content), /支持撤回与置顶的系统提示协议正文/);

  const summary = await client.getPrompt({ name: 'summarize_feishu_table', arguments: { taskId: 'IM-NOTICE' } });
  assert.match(JSON.stringify(summary.messages), /飞书资料|IM 系统提示/);

  const writeAttempt = await client.callTool({
    name: 'report_back_source',
    arguments: { query: 'im-notice', recordId: 'recA', status: '已完成' },
  });
  assert.equal(writeAttempt.isError, true);
  assert.match(JSON.stringify(writeAttempt.content), /仅支持读取/);
});

test('Lanhu catalog saves directory, tracks selected pages, pulls per-page cache, and answers local queries by page relevance', async t => {
  const {
    clearLanhuCooldown,
    getLanhuCatalogState,
    pullLanhuSelectedPages,
    readLanhuCachedPage,
    readLanhuSnapshot,
    saveLanhuCatalog,
    updateLanhuSelection,
  } = await import('../src/tools/lanhu-policy.js');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-lanhu-catalog-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  t.mock.method(os, 'homedir', () => home);
  const projectDir = path.join(home, 'shadow-proj');
  const url = 'https://lanhuapp.com/web/#/prototype?docId=cat1';
  clearLanhuCooldown(url);

  const initial = saveLanhuCatalog(projectDir, url, [
    { title: '废弃 / 旧版群聊', url: 'https://axure-file.lanhuapp.com/old.html' },
    { title: 'IM / 群@功能', url: 'https://axure-file.lanhuapp.com/at.html' },
    { title: 'IM / 群接龙', url: 'https://axure-file.lanhuapp.com/chain.html' },
  ]);
  assert.equal(initial.catalog.pages.length, 3);
  assert.deepEqual(initial.catalog.selectedUrls, []);

  const updatedSel = updateLanhuSelection(projectDir, url, [
    'https://axure-file.lanhuapp.com/at.html',
    'https://axure-file.lanhuapp.com/chain.html',
  ]);
  assert.equal(updatedSel.catalog.selectedUrls.length, 2);

  const pulled = await pullLanhuSelectedPages(
    projectDir,
    url,
    updatedSel.catalog.selectedUrls,
    async (targets, started) => {
      started();
      return targets.map(item => ({
        ...item,
        body: item.title.includes('群@') ? '支持 @所有人 与 @指定成员。' : '支持发起群接龙与追加条目。',
        at: Date.now(),
      }));
    },
  );
  assert.equal(pulled.pulledCount, 2);
  assert.ok(pulled.nextPullAt > Date.now());
  assert.match(readLanhuCachedPage(projectDir, url, 'https://axure-file.lanhuapp.com/at.html')!.body, /@所有人/);
  assert.equal(getLanhuCatalogState(projectDir, url).catalog!.pages.filter(p => p.syncedAt).length, 2);

  const localAnswer = await readLanhuSnapshot(
    projectDir,
    url,
    false,
    async () => { throw new Error('unexpected network'); },
    '群接龙怎么用',
  );
  assert.match(localAnswer.compactText, /支持发起群接龙/);
  assert.match(localAnswer.compactText, /已同步 2 页/);

  const noFetch = async () => { throw new Error('cached pages must not be fetched'); };
  const cachedOnly = await pullLanhuSelectedPages(projectDir, url, updatedSel.catalog.selectedUrls, noFetch);
  assert.equal(cachedOnly.skippedCount, 2);
  assert.equal(cachedOnly.pulledCount, 0);
  assert.equal(cachedOnly.nextPullAt, pulled.nextPullAt);
  const { enqueueLanhuSelectedPages: enqueueCached } = await import('../src/tools/lanhu-policy.js');
  const cachedQueue = enqueueCached(projectDir, url, updatedSel.catalog.selectedUrls, noFetch);
  assert.equal(cachedQueue.queue.running, false);
  assert.equal(cachedQueue.queue.skipped, 2);
  clearLanhuCooldown(url);
  await assert.rejects(pullLanhuSelectedPages(projectDir, url, updatedSel.catalog.selectedUrls,
    async (targets, started) => {
      started();
      return targets.map(p => ({ ...p, at: Date.now(), body: '' }));
    }, { skipCached: false }), /未提取到正文/);
  assert.ok(getLanhuCatalogState(projectDir, url).nextPullAt > Date.now());
  const blockedRefresh = await pullLanhuSelectedPages(projectDir, url, updatedSel.catalog.selectedUrls, noFetch, { skipCached: false });
  assert.match(blockedRefresh.message!, /冷却/);
  assert.match(readLanhuCachedPage(projectDir, url, updatedSel.catalog.selectedUrls[0])!.body, /@所有人/);
  clearLanhuCooldown(url);
  const mixed = await pullLanhuSelectedPages(projectDir, url, updatedSel.catalog.selectedUrls,
    async (targets, started, onPage) => {
      started();
      const pages = targets.map((p, i) => ({ ...p, at: Date.now(), body: i ? '新正文' : '' }));
      pages.forEach(onPage);
      return pages;
    }, { skipCached: false });
  assert.equal(mixed.pulledCount, 1);
  assert.match(mixed.message!, /1 页未提取/);
  assert.match(readLanhuCachedPage(projectDir, url, updatedSel.catalog.selectedUrls[0])!.body, /@所有人/);
  clearLanhuCooldown(url);
  const { LanhuRateLimit, syncLanhuCatalog, enqueueLanhuSelectedPages, cancelLanhuQueue } = await import('../src/tools/lanhu-policy.js');
  const many = Array.from({ length: 35 }, (_, i) => ({
    title: `IM / 页面${i}`,
    url: `https://axure-file.lanhuapp.com/p${i}.html`,
  }));
  saveLanhuCatalog(projectDir, url, many);
  const queued = await pullLanhuSelectedPages(projectDir, url, many.map(p => p.url), async (targets, started) => {
    started();
    assert.equal(targets.length, 35);
    return targets.slice(0, 1).map(item => ({ ...item, body: '第0页正文', at: Date.now() }));
  });
  assert.equal(queued.pulledCount, 1);

  clearLanhuCooldown(url);
  await assert.rejects(
    pullLanhuSelectedPages(projectDir, url, many.slice(0, 3).map(p => p.url), async (targets, started, onPage) => {
      started();
      // p0.html is already cached so it is skipped on resume.
      assert.equal(targets.length, 2);
      onPage({ title: targets[0].title, url: targets[0].url, body: '第一页已保存内容', at: Date.now() });
      throw new LanhuRateLimit(Date.now() + 600_000);
    }),
    /429.*已保存前 1 页/,
  );
  assert.equal(readLanhuCachedPage(projectDir, url, many[1].url)!.body, '第一页已保存内容');
  assert.equal(getLanhuCatalogState(projectDir, url).catalog!.pages.filter(p => p.syncedAt).length, 2);
  await assert.rejects(syncLanhuCatalog(projectDir, url, async () => { throw new Error('unexpected network'); }), /冷却中/);
  assert.doesNotMatch((await readLanhuSnapshot(projectDir, url, false, async () => '')).compactText, /@所有人/);

  clearLanhuCooldown(url);
  assert.throws(() => enqueueLanhuSelectedPages(projectDir, url, [many[2].url], noFetch), /未入队.*冷却/);
  const afterCooldown = getLanhuCatalogState(projectDir, url).nextPullAt + 1;
  t.mock.method(Date, 'now', () => afterCooldown);
  let releaseBatch!: () => void;
  const gate = new Promise<void>(resolve => { releaseBatch = resolve; });
  const enq = enqueueLanhuSelectedPages(projectDir, url, many.slice(2, 4).map(p => p.url), async (_targets, started, _onPage, shouldAbort) => {
    started();
    await gate;
    assert.equal(shouldAbort(), true);
    return [];
  });
  assert.equal(enq.queue.running, true);
  const cancelled = cancelLanhuQueue(projectDir, url);
  assert.equal(cancelled.queue!.cancelled, true);
  releaseBatch();
  await delay(30);
  assert.equal(getLanhuCatalogState(projectDir, url).queue!.running, false);
});

test('a competing project is rejected before enqueue and can retry after the shared pull slot is released', async t => {
  const { enqueueLanhuSelectedPages, getLanhuCatalogState, pullLanhuSelectedPages, saveLanhuCatalog } = await import('../src/tools/lanhu-policy.js');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-lanhu-slot-'));
  t.mock.method(os, 'homedir', () => home);
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const a = path.join(home, 'a'), b = path.join(home, 'b');
  const address = 'https://example.invalid/catalog';
  const [first, second] = ['first', 'second'].map(title => ({ title, url: address + '/' + title }));
  saveLanhuCatalog(a, address, [first]);
  saveLanhuCatalog(b, address, [first, second]);
  await pullLanhuSelectedPages(b, address, [first.url], async () => [{ ...first, at: 1, body: 'cached' }]);
  let finish!: () => void;
  const gate = new Promise<void>(resolve => { finish = resolve; });
  const active = enqueueLanhuSelectedPages(a, address, [first.url], async () => {
    await gate;
    return [{ ...first, at: 1, body: 'done' }];
  });
  const fetchB = t.mock.fn(async () => [{ ...second, at: 1, body: 'second' }]);
  try {
    assert.throws(() => enqueueLanhuSelectedPages(b, address, [second.url], fetchB), /本次未入队.*已有蓝湖拉取/);
    const rejected = getLanhuCatalogState(b, address);
    assert.equal(rejected.queue, null);
    assert.deepEqual(rejected.catalog?.selectedUrls, [first.url]);
    const cached = enqueueLanhuSelectedPages(b, address, [first.url], fetchB);
    assert.equal(cached.queue.running, false);
    assert.equal(cached.queue.skipped, 1);
    assert.equal(fetchB.mock.callCount(), 0);
  } finally {
    finish();
    await new Promise<void>(resolve => setImmediate(resolve));
  }
  assert.equal(active.queue.running, false);
  assert.equal(active.queue.completed, 1);
  const retried = enqueueLanhuSelectedPages(b, address, [first.url, second.url], fetchB);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(retried.queue.running, false);
  assert.equal(retried.queue.lastError, undefined);
  assert.equal(retried.queue.completed, 1);
  assert.equal(retried.queue.skipped, 1);
  assert.equal(fetchB.mock.callCount(), 1);
  assert.deepEqual(getLanhuCatalogState(b, address).catalog?.selectedUrls, [first.url, second.url]);
});

test('finishing a Lanhu pull never writes an older selection back to the catalog', async t => {
  const { clearLanhuCooldown, getLanhuCatalogState, pullLanhuSelectedPages, readLanhuCachedPage, saveLanhuCatalog, updateLanhuSelection } = await import('../src/tools/lanhu-policy.js');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-lanhu-selection-'));
  t.mock.method(os, 'homedir', () => home);
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const address = 'https://example.invalid/catalog';
  const pages = ['alpha', 'beta'].map(title => ({ title, url: address + '/' + title }));
  for (const outcome of ['success', 'partial', 'empty', 'implicit']) {
    const store = path.join(home, outcome);
    const [alpha, beta] = pages;
    saveLanhuCatalog(store, address, pages, []);
    clearLanhuCooldown(address);
    const pull = pullLanhuSelectedPages(store, address, [alpha.url], async (_, started, onPage) => {
      started();
      if (outcome !== 'implicit') updateLanhuSelection(store, address, [beta.url]);
      if (outcome !== 'empty') onPage({ ...alpha, at: 1, body: 'Alpha snapshot' });
      if (outcome === 'partial' || outcome === 'empty') throw new Error('interrupted');
      return [];
    });
    const expected = outcome === 'implicit' ? [alpha.url] : [beta.url];
    if (outcome === 'success' || outcome === 'implicit') assert.deepEqual((await pull).catalog.selectedUrls, expected);
    else await assert.rejects(pull, /interrupted/);
    assert.deepEqual(getLanhuCatalogState(store, address).catalog?.selectedUrls, expected);
    assert.equal(readLanhuCachedPage(store, address, alpha.url)?.body, outcome === 'empty' ? undefined : 'Alpha snapshot');
  }
});

test('partial Lanhu queue failure persists failedPages and retryFailedLanhuPages retries only failed URLs under scope cooldown while respecting 429', async t => {
  const {
    LanhuRateLimit,
    enqueueLanhuSelectedPages,
    getLanhuCatalogState,
    retryFailedLanhuPages,
    saveLanhuCatalog,
  } = await import('../src/tools/lanhu-policy.js');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-lanhu-retry-'));
  t.mock.method(os, 'homedir', () => home);
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const projectDir = path.join(home, 'proj');
  const address = 'https://example.invalid/retry-catalog';
  const pages = [
    { title: '模块 / 页面A', url: `${address}/a` },
    { title: '模块 / 页面B', url: `${address}/b` },
    { title: '模块 / 页面C', url: `${address}/c` },
  ];
  saveLanhuCatalog(projectDir, address, pages);

  // Initial queued pull: A succeeds, B and C return empty body (missed).
  const initial = enqueueLanhuSelectedPages(
    projectDir,
    address,
    pages.map(p => p.url),
    async (targets, started, onPage) => {
      started();
      for (const item of targets) {
        onPage({ ...item, body: item.url.endsWith('/a') ? '页面A正文' : '', at: Date.now() });
      }
      return [];
    },
  );
  assert.equal(initial.queue.running, true);
  await delay(30);

  const afterPartial = getLanhuCatalogState(projectDir, address);
  assert.equal(afterPartial.queue?.running, false);
  assert.match(afterPartial.queue?.lastError ?? '', /另有 2 页未提取到正文/);
  assert.deepEqual(afterPartial.queue?.failedPages?.map(p => p.url), [pages[1].url, pages[2].url]);
  assert.deepEqual(afterPartial.catalog?.failedPages?.map(p => p.url), [pages[1].url, pages[2].url]);
  assert.deepEqual(afterPartial.catalog?.selectedUrls, pages.map(p => p.url));
  assert.ok(afterPartial.nextPullAt > Date.now());
  assert.equal(afterPartial.serviceNextPullAt, 0);

  // Scope cooldown is active, yet retryFailedLanhuPages retries ONLY B and C while keeping selectedUrls intact.
  const retriedUrls1: string[] = [];
  const retry1 = retryFailedLanhuPages(
    projectDir,
    address,
    async (targets, started, onPage) => {
      started();
      retriedUrls1.push(...targets.map(item => item.url));
      onPage({ ...targets[0], body: '页面B重试正文', at: Date.now() });
      onPage({ ...targets[1], body: '', at: Date.now() });
      return [];
    },
  );
  assert.equal(retry1.queue.running, true);
  await delay(30);

  assert.deepEqual(retriedUrls1, [pages[1].url, pages[2].url]);
  const afterRetry1 = getLanhuCatalogState(projectDir, address);
  assert.equal(afterRetry1.queue?.running, false);
  assert.deepEqual(afterRetry1.catalog?.selectedUrls, pages.map(p => p.url));
  assert.deepEqual(afterRetry1.queue?.failedPages?.map(p => p.url), [pages[2].url]);
  assert.deepEqual(afterRetry1.catalog?.failedPages?.map(p => p.url), [pages[2].url]);

  // Second retry encounters HTTP 429 on C: records service backoff and preserves C as failed.
  retryFailedLanhuPages(
    projectDir,
    address,
    async (_targets, started) => {
      started();
      throw new LanhuRateLimit(Date.now() + 600_000);
    },
  );
  await delay(30);

  const after429 = getLanhuCatalogState(projectDir, address);
  assert.equal(after429.queue?.running, false);
  assert.match(after429.queue?.lastError ?? '', /429/);
  assert.ok(after429.serviceNextPullAt > Date.now());
  assert.deepEqual(after429.catalog?.failedPages?.map(p => p.url), [pages[2].url]);

  // Active 429 service limit must block retryFailedLanhuPages.
  assert.throws(
    () => retryFailedLanhuPages(projectDir, address, async () => []),
    /本次未入队.*429/,
  );

  // Once 429 service window expires, retrying C clears failedPages completely.
  const expired = after429.serviceNextPullAt + 1;
  t.mock.method(Date, 'now', () => expired);
  const retriedUrls2: string[] = [];
  retryFailedLanhuPages(
    projectDir,
    address,
    async (targets, started, onPage) => {
      started();
      retriedUrls2.push(...targets.map(item => item.url));
      for (const item of targets) onPage({ ...item, body: '页面C重试正文', at: expired });
      return [];
    },
  );
  await delay(30);

  assert.deepEqual(retriedUrls2, [pages[2].url]);
  const afterFinal = getLanhuCatalogState(projectDir, address);
  assert.equal(afterFinal.queue?.running, false);
  assert.equal(afterFinal.queue?.lastError, undefined);
  assert.equal(afterFinal.queue?.failedPages, undefined);
  assert.equal(afterFinal.catalog?.failedPages, undefined);
  assert.equal(afterFinal.catalog?.pages.filter(p => Boolean(p.syncedAt)).length, 3);
});

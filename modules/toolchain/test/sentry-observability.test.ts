import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { PluginMarket } from '../src/plugins/market.js';
import { ShadowWorkspace } from '../src/workspace/shadow-workspace.js';
import { parsePluginArgs } from '../src/cli/plugin-cli.js';

test('Sentry lifecycle, scoped GETs, release filtering and deterministic redacted packets', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-sentry-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const project = path.join(root, 'host');
  fs.mkdirSync(project);
  const ws = new ShadowWorkspace(project, path.join(root, 'cache'));
  const packaged = process.env.LOOM_TEST_PACKAGED_TOOLCHAIN;
  const Market = packaged
    ? (await import(pathToFileURL(path.join(packaged, 'dist/plugins/market.js')).href)).PluginMarket as typeof PluginMarket
    : PluginMarket;
  const market = new Market(ws, path.join(root, 'config'));
  const id = 'sentry-observability';
  const token = 'sensitive-test-token';
  const captured: URL[] = [];
  const server = createServer((req, res) => {
    const url = new URL(req.url!, 'http://localhost');
    captured.push(url);
    assert.equal(req.method, 'GET');
    if (req.headers.authorization !== 'Bearer ' + token) {
      res.writeHead(401).end(token);
      return;
    }
    const issue = { id: '19', project: { slug: 'backend' }, title: token, status: 'unresolved',
      count: '2', userCount: 1, lastSeen: '2026-01-02', permalink: 'https://sentry.example/issues/19/' };
    const routes: Record<string, unknown> = {
      '/api/0/': { auth: { scopes: ['project:read'] } },
      '/api/0/projects/org/backend/': { slug: 'backend' }, '/api/0/projects/org/ui/': { slug: 'ui' },
      '/api/0/projects/org/backend/issues/': [issue], '/api/0/projects/org/ui/issues/': [],
      '/api/0/organizations/org/issues/19/': issue,
      '/api/0/organizations/org/issues/19/events/latest/': { eventID: 'latest', entries: [
        { type: 'exception', data: { values: [{ type: 'Error', value: token, stacktrace: {
          frames: [{ filename: 'app.ts', function: 'run', lineNo: 9, context: [[9,'throw err']] }],
        } }] } }, { type: 'breadcrumbs', data: { values: Array.from({ length: 22 }, (_, i) => ({ message: String(i) })) } },
      ], tags: [{ key: 'release', value: 'v1' }, { key: 'os', value: 'Linux' }, { key: 'runtime', value: 'node' }] },
    };
    if (!(url.pathname in routes)) res.writeHead(404);
    res.end(JSON.stringify(routes[url.pathname]));
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const call = async (command: string, args = {}) => {
    const result = await market.command({ command, id, ...args });
    assert.ok(!JSON.stringify(result).includes(token));
    return result;
  };
  for (const [key, value] of Object.entries({ baseUrl: 'http://127.0.0.1:' + address.port,
    orgSlug: 'org', projectSlug: 'ui, backend', environment: 'production', authToken: 'wrong' })) {
    assert.ok((await call('plugin_config_set', { key, value })).ok);
  }
  assert.equal((await call('plugin_doctor')).ok, false);
  await call('plugin_config_set', { key: 'authToken', value: '' });
  const envToken = process.env.SENTRY_AUTH_TOKEN;
  try {
    process.env.SENTRY_AUTH_TOKEN = token;
    assert.ok((await call('plugin_doctor')).ok);
  } finally {
    if (envToken === undefined) delete process.env.SENTRY_AUTH_TOKEN;
    else process.env.SENTRY_AUTH_TOKEN = envToken;
  }
  await call('plugin_config_set', { key: 'authToken', value: token });
  assert.ok((await call('plugin_doctor')).ok);
  const query = (action: string, input = {}) => call('plugin_sentry', { action, input });
  assert.equal((await query('sentry_list_issues')).ok, false);
  await call('plugin_enable');
  const listed = await query('sentry_list_issues', { sort: 'freq' });
  assert.ok(listed.ok && 'issues' in listed.result && listed.result.issues?.length === 1);
  assert.equal(captured.at(-1)?.searchParams.get('sort'), 'freq');
  assert.equal(captured.at(-1)?.searchParams.get('query'), 'is:unresolved');
  assert.equal(captured.at(-1)?.searchParams.get('environment'), 'production');
  assert.ok((await query('sentry_release_regressions', { release: 'v1' })).ok);
  assert.equal(captured.at(-1)?.searchParams.get('query'), 'is:unresolved firstRelease:"v1"');
  const crash = await query('sentry_get_crash_packet', { issueId: '19' });
  assert.deepEqual(crash, await query('sentry_get_crash_packet', { issueId: '19' }));
  assert.ok(crash.ok && 'markdown' in crash.result);
  const packet = JSON.parse(JSON.stringify(crash.result.packet));
  assert.match(crash.result.markdown!, /app\.ts:9 \(run\)\n    9  throw err/);
  assert.match(crash.result.markdown!, /## Breadcrumbs\n- 2\n- 3/);
  assert.deepEqual(packet.errors, [{ type: 'Error', message: '[redacted]', frames: [
    { file: 'app.ts', function: 'run', line: 9, context: [[9,'throw err']] },
  ] }]);
  assert.deepEqual(packet.breadcrumbs.map((b: {message:string}) => b.message), Array.from({length:20}, (_,i) => String(i+2)));
  assert.deepEqual([packet.os,packet.runtime,packet.release], ['Linux','node','v1']);
  assert.deepEqual(await query('recent'), listed);
  for (const name of ['plugin_logs','plugin_status','plugin_config_get','plugin_cache_clear','plugin_recover','plugin_disable'])
    assert.ok((await call(name)).ok);
  assert.deepEqual(fs.readdirSync(project), []);
  assert.throws(() => parsePluginArgs(['config','set',id,'--key','authToken','--value',token]));
  assert.ok(parsePluginArgs(['config','set',id,'--key','authToken','--stdin']).fromStdin);
});

test('one MCP session follows project enable and disable changes', async t => {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js');
  const { setTimeout: delay } = await import('node:timers/promises');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-sentry-mcp-'));
  const project = path.join(root, 'host');
  fs.mkdirSync(project);
  const ws = new ShadowWorkspace(project, path.join(root,'cache'));
  const market = new PluginMarket(ws, path.join(root,'.config','quiteer-loom'));
  const client = new Client({ name: 'sentry-test', version: '1' });
  t.after(async () => { await client.close(); fs.rmSync(root, { recursive: true, force: true }); });
  await client.connect(new StdioClientTransport({
    command: process.execPath, args: ['--import','tsx',fileURLToPath(new URL('../src/mcp/server.ts', import.meta.url)),'--project',project],
    env: { HOME: root, USERPROFILE: root, SHADOW_TOOLCHAIN_CACHE_DIR: path.join(root,'cache') },
  }));
  const names = async () => (await client.listTools()).tools.filter(tool => tool.name.startsWith('sentry-observability_'));
  assert.equal((await names()).length, 0);
  for (const enabled of [true,false]) {
    assert.ok((await market.command({ command: enabled ? 'plugin_enable' : 'plugin_disable', id: 'sentry-observability' })).ok);
    const deadline = Date.now() + 6000;
    const count = enabled ? 3 : 0;
    while ((await names()).length !== count && Date.now() < deadline) await delay(100);
    const tools = await names();
    assert.equal(tools.length, count);
    assert.ok(tools.every(tool => tool.annotations?.readOnlyHint));
  }
});

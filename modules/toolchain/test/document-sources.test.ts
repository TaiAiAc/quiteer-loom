import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer, type RequestListener } from 'node:http';
import { fileURLToPath } from 'node:url';
import test, { type TestContext } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ShadowToolchainDaemon } from '../src/daemon/daemon.js';
import { ShadowWorkspace } from '../src/workspace/shadow-workspace.js';
import { documentUrl, readDocument } from '../src/tools/document-reader.js';
import { manageDocumentLogin, pullConfiguredSource, saveConfiguredSource } from '../src/tools/sources-registry.js';

async function site(t: TestContext, handle: RequestListener) {
  const server = createServer(handle);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  return 'http://127.0.0.1:' + address.port;
}

function projects(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-doc-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return ['A', 'B'].map(name => {
    const project = path.join(root, name);
    fs.mkdirSync(project);
    return new ShadowWorkspace(project, path.join(root, 'cache'));
  });
}

function source(url: string, alias = 'orders', label = '订单') {
  return { alias, label, url, kind: 'api-doc' as const, pluginId: 'builtin-document', releaseVersion: 'v1' };
}

test('project-bound MCP stdio reads the registered API and cites the selected operation', async t => {
  const base = await site(t, (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    const required = req.url === '/A' ? 'orderId' : 'externalRef';
    res.end(JSON.stringify({ openapi: '3.1.0', info: { title: 'API' }, paths: {
      '/refund': { post: { summary: '退款', parameters: [{ $ref: '#/components/parameters/id' }] } },
    }, components: { parameters: { id: { name: required, in: 'query', required: true } } } }));
  });
  const [a, b] = projects(t);
  saveConfiguredSource(a, source(base + '/A'));
  saveConfiguredSource(b, source(base + '/B'));
  for (const [ws, required, other] of [[a, 'orderId', 'externalRef'], [b, 'externalRef', 'orderId']] as const) {
    const cache = path.dirname(ws.paths.rootDir);
    const daemon = new ShadowToolchainDaemon({ projectRoot: ws.paths.projectRoot, cacheBaseDir: cache,
      enableWatcher: false, enableLint: false, enableTypecheck: false });
    await daemon.start();
    const client = new Client({ name: 'doc-qa', version: '1' });
    try {
      await client.connect(new StdioClientTransport({ command: process.execPath, args: ['--import', 'tsx',
        fileURLToPath(new URL('../src/mcp/server.ts', import.meta.url)), '--project', ws.paths.projectRoot],
        env: { SHADOW_TOOLCHAIN_CACHE_DIR: cache } }));
      const result = await client.callTool({ name: 'pull_source', arguments: { query: '查一下订单退款接口需要哪些参数' } });
      assert.ok(!result.isError);
      const body = (result.content as Array<{text: string}>)[0].text;
      assert.match(body, /POST \/refund/);
      assert.match(body, /#\/paths\/~1refund\/post/);
      assert.ok(body.includes(required) && !body.includes(other));
      assert.match(body, /"required":true/);
    } finally { await client.close(); await daemon.stop(); }
    assert.deepEqual(fs.readdirSync(ws.paths.projectRoot), []);
  }
});

test('ambiguous docs ask for the name; a scenario matches its purpose and returns a heading link', async t => {
  const [ws] = projects(t);
  const base = await site(t, (_req, res) => {
    res.setHeader('Content-Type', 'text/html');
    res.end('<html><head><title>政策</title></head><body><main><h2 id="after">售后期限</h2><p>七天内</p><script>private-script</script></main></body></html>');
  });
  saveConfiguredSource(ws, source(base, 'orders', '订单接口文档'));
  saveConfiguredSource(ws, source(base, 'payments', '支付'));
  saveConfiguredSource(ws, { ...source(base, 'service', '售后手册'), kind: 'scenario', purpose: '退款期限和售后政策' });
  await assert.rejects(pullConfiguredSource(ws, '查一下接口文档'), /orders.*payments/);
  const { source: match, compactText } = await pullConfiguredSource(ws, '退款期限怎么规定');
  assert.equal(match.alias, 'service');
  assert.ok(compactText.includes(base + '/#after') && compactText.includes('七天内'));
  assert.doesNotMatch(compactText, /private-script/);
});

test('YAML Swagger and password or credential-bearing URLs', () => {
  const url = new URL('https://docs.example.org/v2.yaml');
  const text = readDocument('swagger: "2.0"\ninfo: { title: 示例 }\npaths: { /items: { get: { summary: 清单 } } }', 'text/plain', url, '清单');
  assert.match(text, /GET \/items 清单/);
  assert.throws(() => readDocument('<html><body><input type="password"></body></html>', 'text/html', new URL('https://docs.example.org'), ''), /需要登录/);
  for (const value of ['file:///tmp/test', 'https://user:pass@example.org', 'https://example.org/?access_token=x']) {
    assert.throws(() => documentUrl(value));
  }
});

test('rendered Swagger UI exposes operations hidden in the initial HTML shell', {
  skip: !process.env.LOOM_TEST_DOCUMENT_BROWSER && 'Requires Chrome',
}, async t => {
  const [ws] = projects(t);
  const base = await site(t, (_req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(`<html><body><div id="swagger-ui">Loading</div><script>
      window.ui = { specSelectors: { specJson: () => ({ toJS: () => ({
        openapi: '3.0.1', info: { title: '动态订单' }, paths: { '/refund': { post: { operationId: 'refundOrder' } } }
      }) }) } };
    </script></body></html>`);
  });
  saveConfiguredSource(ws, source(base));
  assert.match((await pullConfiguredSource(ws, 'orders')).compactText, /POST \/refund refundOrder/);
});

for (const reader of ['api-doc', 'lanhu'] as const) {
  test(`${reader} manual login, saved session, expiry, forget and project isolation in real Chromium`, {
    skip: !process.env.LOOM_TEST_DOCUMENT_BROWSER && 'Set LOOM_TEST_DOCUMENT_BROWSER=1 with a desktop display and Chrome installed',
  }, async t => {
    const [ws, other] = projects(t);
    t.mock.method(os, 'homedir', () => path.dirname(ws.paths.projectRoot));
    let clock = Date.now();
    t.mock.method(Date, 'now', () => clock);
    const pull = (project: ShadowWorkspace) => {
      clock += 610_000;
      return pullConfiguredSource(project, 'orders', undefined, undefined, true);
    };
    let allowLogin = false;
    let expired = false;
    const base = await site(t, (req, res) => {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      if (allowLogin) res.setHeader('Set-Cookie', 'doc_fixture=private-fixture-value; HttpOnly; Path=/');
      if (expired || (!allowLogin && !req.headers.cookie?.includes('doc_fixture=private-fixture-value'))) {
        res.writeHead(401); res.end('login'); return;
      }
      res.end('<html><body><div id="base"><p class="ax_default">限定文档正文</p></div></body></html>');
    });
    for (const project of [ws, other]) saveConfiguredSource(project, { ...source(base), kind: reader,
      pluginId: reader === 'lanhu' ? 'quiteer-plugin-lanhu' : 'builtin-document' });
    await assert.rejects(pull(ws), /需要登录/);
    allowLogin = true;
    try {
      await manageDocumentLogin(ws, 'orders', 'start');
      allowLogin = false;
      await manageDocumentLogin(ws, 'orders', 'finish');
      const reopened = new ShadowWorkspace(ws.paths.projectRoot, path.dirname(ws.paths.rootDir));
      const { compactText } = await pull(reopened);
      assert.match(compactText, /限定文档正文/);
      assert.doesNotMatch(compactText, /private-fixture-value/);
      const dir = path.join(ws.paths.rootDir, 'document-sessions');
      const [file] = fs.readdirSync(dir);
      if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(dir, file)).mode & 0o777, 0o600);
      await assert.rejects(pull(other), /需要登录/);
      expired = true;
      await assert.rejects(pull(ws), /需要登录/);
    } finally { await manageDocumentLogin(ws, 'orders', 'forget'); }
    assert.equal((await manageDocumentLogin(ws, 'orders', 'status')).compactText, '未保存登录');
    assert.deepEqual(fs.readdirSync(ws.paths.projectRoot), []);
  });
}

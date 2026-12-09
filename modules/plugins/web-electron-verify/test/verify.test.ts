import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createServer } from 'node:http';
import { once } from 'node:events';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { PluginMarket } from '../../../toolchain/src/plugins/market.js';
import { ShadowWorkspace } from '../../../toolchain/src/workspace/shadow-workspace.js';
import { run } from '../src/cli.mjs';
import { probeCdp } from '../src/doctor.mjs';
import { parseConsole, parseNetwork } from '../src/mcp.mjs';
import { manifest, normalizeConfig, workspace } from '../src/workspace.mjs';

function fixture(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-verify-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const project = path.join(root, 'project');
  fs.mkdirSync(project);
  const env = { SHADOW_TOOLCHAIN_CACHE_DIR: path.join(root, 'cache') };
  return { root, project, env, home: root, ...workspace(project, env, root) };
}

test('registers a v1 drawer and recommends it for each supported stack', async t => {
  const { root, project, cachePath, env } = fixture(t);
  const loom = new ShadowWorkspace(project, env.SHADOW_TOOLCHAIN_CACHE_DIR);
  const market = new PluginMarket(loom, path.join(root, 'config'));
  for (const [dependency, stack] of Object.entries({
    electron: 'electron', vue: 'vue', react: 'react', vite: 'vite', '@playwright/test': 'playwright',
  })) {
    fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ devDependencies: { [dependency]: '*' } }));
    const list = await market.command({ command: 'plugin_list' });
    assert.equal(list.ok, true);
    if (!list.ok || !Array.isArray(list.result)) assert.fail('expected the plugin list');
    const plugin = list.result.find(item => item.manifest.id === manifest.id);
    assert.deepEqual(plugin?.manifest, manifest);
    assert.equal(plugin?.recommended, true);
    assert.deepEqual(plugin?.matchedStacks, [stack]);
  }
  assert.equal(cachePath, path.join(loom.paths.rootDir, 'plugins', manifest.id));
  assert.deepEqual(normalizeConfig(), {
    cdpEndpoint: 'http://127.0.0.1:9222', preferCliOverMcp: true, reuseRunningInstance: true,
  });
});

test('validates actual CDP discovery and rejects HTTP impostors', async t => {
  const server = createServer((request, response) => {
    if (request.url !== '/json/version') return response.writeHead(404).end();
    response.end(JSON.stringify({ Browser: 'Chrome/123', webSocketDebuggerUrl: 'ws://127.0.0.1/devtools/browser/id' }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const endpoint = 'http://127.0.0.1:' + address.port;
  assert.equal(await probeCdp(endpoint), 'Chrome/123');
  assert.equal(await probeCdp(endpoint + '/wrong'), undefined);
  assert.throws(() => normalizeConfig({ cdpEndpoint: 'http://user:password@127.0.0.1/' }), { code: 'CONFIG_INVALID' });
});

const fakeInspect = async () => ({ backend: 'playwright-cli', tool: {}, checks: [{ key: 'cdp', status: 'pass' }] });

const capture = async (_: unknown, { screenshotPath }: { screenshotPath: string }) => {
  fs.writeFileSync(screenshotPath, Buffer.from('89504e470d0a1a0a', 'hex'));
  return { url: 'https://localhost/page?secret=value', consoleLogs: [{ level: 'error', text: 'broken' }],
    networkErrors: [{ method: 'GET', status: 503 }], dom: '<h1>Fixture</h1>', domFormat: 'html' };
};

test('publishes identical captures once and clears only this plugin cache', async t => {
  const setup = fixture(t);
  const args = ['--project', setup.project];
  const deps = { ...setup, inspect: fakeInspect, capture };
  const results = await Promise.all([run(['capture-bundle', ...args], deps), run(['capture-bundle', ...args], deps)]);
  assert.deepEqual(results[0], results[1]);
  const summary = results[0];
  assert.equal(summary.consoleErrorCount, 1);
  assert.equal(summary.networkErrorCount, 1);
  assert.ok(path.isAbsolute(summary.screenshotPath!));
  assert.ok(summary.screenshotPath?.startsWith(setup.cachePath + path.sep));
  assert.equal(JSON.stringify(summary).includes('secret'), false);
  const record = JSON.parse(fs.readFileSync(summary.bundlePath!, 'utf8'));
  for (const artifact of record.artifacts) {
    const file = path.join(path.dirname(summary.bundlePath!), artifact.name);
    assert.equal(createHash('sha256').update(fs.readFileSync(file)).digest('hex'), artifact.sha256);
  }
  assert.equal(fs.readdirSync(setup.cachePath).length, 1);
  assert.deepEqual(fs.readdirSync(setup.project), []);
  const sibling = path.join(path.dirname(setup.cachePath), 'different-plugin');
  fs.mkdirSync(sibling);
  await run(['cache', 'clear', ...args], deps);
  assert.equal(fs.existsSync(setup.cachePath), false);
  assert.equal(fs.existsSync(sibling), true);
});

test('returns findings and incomplete captures as errors, and honors reuse policy', async t => {
  const setup = fixture(t);
  const args = ['--project', setup.project];
  const deps = { ...setup, inspect: fakeInspect,
    capture: async () => ({ url: 'file:///renderer.html', consoleLogs: [{ level: 'error', text: 'bad' }] }) };
  await assert.rejects(run(['capture-bundle', ...args], deps), { code: 'INCOMPLETE_CAPTURE' });
  assert.deepEqual(fs.readdirSync(setup.cachePath), []);
  await assert.rejects(run(['console-errors', ...args], deps), { code: 'CONSOLE_ERRORS' });
  fs.mkdirSync(path.dirname(setup.configPath), { recursive: true });
  fs.writeFileSync(setup.configPath, JSON.stringify({ values: { reuseRunningInstance: false, devCommand: 'pnpm dev:with-im' } }));
  await assert.rejects(run(['attach-check', ...args], deps), { code: 'FRESH_INSTANCE_REQUIRED' });
  assert.equal((await run(['attach-check', '--fresh-instance', ...args], deps)).ok, true);
});

test('rejects cache aliases and settings with wrong types', async t => {
  const setup = fixture(t);
  fs.mkdirSync(path.dirname(setup.cachePath), { recursive: true });
  fs.symlinkSync(setup.project, setup.cachePath, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(run(['cache', 'clear', '--project', setup.project], setup), { code: 'CACHE_UNSAFE' });
  assert.deepEqual(fs.readdirSync(setup.project), []);
  assert.throws(() => normalizeConfig({ preferCliOverMcp: 'false' }), { code: 'CONFIG_INVALID' });
});

test('prints a compact structured failure with a nonzero exit status', () => {
  const result = spawnSync(process.execPath, [fileURLToPath(new URL('../src/cli.mjs', import.meta.url)),
    'unknown', '--json'], { encoding: 'utf8' });
  assert.equal(result.status, 1, result.stderr);
  assert.equal(result.stdout.trim().split('\n').length, 1);
  assert.deepEqual(Object.assign({}, JSON.parse(result.stdout), { message: undefined }),
    { ok: false, incomplete: true, code: 'INVALID_ARGUMENTS', message: undefined });
});

test('interprets Chrome DevTools bridge errors and rejects unknown response formats', () => {
  assert.deepEqual(parseConsole('## Console messages\nmsgid=1 [error] first\nsecond\nmsgid=2 [log] third'), [
    { level: 'error', text: 'first\nsecond' }, { level: 'log', text: 'third' },
  ]);
  assert.deepEqual(parseNetwork('## Network requests\nreqid=1 GET http://test/ [200]\nreqid=2 POST http://test/ [503]\nreqid=3 GET http://test/ [net::ERR_FAILED]'),
    [{ method: 'POST', url: 'http://test/', status: 503, failure: null },
     { method: 'GET', url: 'http://test/', status: null, failure: 'net::ERR_FAILED' }]);
  assert.throws(() => parseNetwork('Unexpected server output'));
});

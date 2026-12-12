import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { PluginMarket } from '../../../toolchain/src/plugins/market.js';
import { ShadowWorkspace } from '../../../toolchain/src/workspace/shadow-workspace.js';
import { projectCache } from '../src/cache.mjs';

const entry = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));
const realPython = process.env.QUITEER_GRAPHIFY_TEST_PYTHON;
const fixture = (t: { after(fn: () => void): void }) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-gfy-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const project = fs.realpathSync(fs.mkdirSync(path.join(dir, 'host'), { recursive: true })!);
  const home = fs.mkdirSync(path.join(dir, 'home'), { recursive: true })!;
  const cache = new ShadowWorkspace(project, path.join(home, '.cache', 'shadow-toolchain')).paths.rootDir;
  return {
    dir, project, cache: path.join(cache, 'plugins', 'graphify'),
    cli(args: string[], python = path.join(dir, 'missing-python'), env = {}) {
      const run = spawnSync(process.execPath, [entry, ...args, '--project', project, '--json'], {
        encoding: 'utf8', env: { ...process.env, HOME: home, USERPROFILE: home, QUITEER_GRAPHIFY_PYTHON: python, ...env },
        timeout: 120_000,
      });
      assert.ifError(run.error);
      assert.equal(run.stdout.trimEnd().split('\n').length, 1, run.stderr);
      return { exit: run.status, body: JSON.parse(run.stdout) };
    },
  };
};

test('doctor and build return structured failure when Graphify is unavailable', t => {
  const { cli, project } = fixture(t);
  for (const command of ['doctor', 'build']) {
    const { exit, body } = cli([command]);
    assert.equal(exit, 1);
    assert.equal(body.code, 'PLUGIN_RUNTIME_UNAVAILABLE');
    assert.equal(body.incomplete, true);
    assert.match(body.installCmd, /uv tool install.*graphifyy/);
    assert.deepEqual(body.checks.map((check: { status: string }) => check.status), ['fail', 'fail']);
  }
  assert.deepEqual(fs.readdirSync(project), []);
  assert.equal(cli(['query', 'path', 'one']).body.code, 'INVALID_PLUGIN_REQUEST');
});

test('rejects a linked cache ancestor and linked or hardlinked output files', t => {
  const { cli, project, cache } = fixture(t);
  const hostFile = path.join(project, 'graph.json');
  fs.writeFileSync(hostFile, 'preserve');
  fs.mkdirSync(path.dirname(cache), { recursive: true });
  fs.symlinkSync(project, cache, 'junction');
  assert.equal(cli(['build']).body.code, 'PLUGIN_STORAGE_UNSAFE');
  assert.equal(cli(['cache', 'clear']).body.code, 'PLUGIN_STORAGE_UNSAFE');
  fs.unlinkSync(cache);
  fs.mkdirSync(cache);
  fs.symlinkSync(project, path.join(cache, 'current'), 'junction');
  assert.equal(cli(['status']).body.code, 'PLUGIN_STORAGE_UNSAFE');
  fs.unlinkSync(path.join(cache, 'current'));
  fs.linkSync(hostFile, path.join(cache, 'hardlink.json'));
  assert.equal(cli(['cache', 'clear']).body.code, 'PLUGIN_STORAGE_UNSAFE');
  assert.equal(fs.readFileSync(hostFile, 'utf8'), 'preserve');
});

test('refuses a cache inside the project and rejects concurrent writes', t => {
  const { cli, project, cache } = fixture(t);
  assert.equal(cli(['build'], undefined, { HOME: project, USERPROFILE: project }).body.code, 'PLUGIN_STORAGE_UNSAFE');
  assert.deepEqual(fs.readdirSync(project), []);
  fs.mkdirSync(path.join(cache, '.lock'), { recursive: true });
  assert.equal(cli(['cache', 'clear']).body.code, 'PLUGIN_BUSY');
});

test('queries graph facts, ranks degree, reports status and clears the plugin cache', t => {
  const { cli, cache } = fixture(t);
  assert.deepEqual(cli(['status']).body.result, { builtAt: null, nodes: 0, edges: 0, cacheBytes: 0 });
  const output = path.join(cache, 'current', 'graphify-out');
  fs.mkdirSync(output, { recursive: true });
  const a = { id: 'a', label: 'Alpha', source_file: 'a.ts', source_location: 'L2' };
  const b = { id: 'b', label: 'Beta' };
  const c = { id: 'c', label: 'Gamma' };
  const links = [{ source: 'a', target: 'b' }, { source: 'b', target: 'c' }];
  fs.writeFileSync(path.join(output, 'graph.json'), JSON.stringify({ directed: true, nodes: [a, b, c], links }));
  assert.deepEqual(cli(['query', 'node', 'Alpha']).body.result, a);
  assert.deepEqual(cli(['query', 'neighbors', 'b']).body.result, { node: b, nodes: [a, c], links });
  assert.deepEqual(cli(['query', 'path', 'a', 'c']).body.result, { nodes: [a, b, c], links });
  assert.deepEqual(cli(['query', 'path', 'c', 'a']).body.result, { nodes: [], links: [] });
  assert.deepEqual(cli(['god-nodes']).body.result[0], { node: b, degree: 2 });
  assert.equal(cli(['status']).body.result.edges, 2);
  assert.ok(cli(['status']).body.result.cacheBytes > 0);
  assert.equal(cli(['cache', 'clear']).exit, 0);
  assert.equal(cli(['cache', 'clear']).exit, 0);
  assert.equal(cli(['status']).body.result.cacheBytes, 0);
});

test('market recommends Graphify and its circuit breaker isolates failures', async t => {
  const { project, dir } = fixture(t);
  fs.writeFileSync(path.join(project, 'main.py'), 'print(1)');
  const workspace = new ShadowWorkspace(project, path.join(dir, 'shadow'));
  const market = new PluginMarket(workspace, path.join(dir, 'settings'));
  const list = await market.command({ command: 'plugin_list' });
  assert.ok(list.ok && Array.isArray(list.result));
  assert.equal(list.result.find(item => item.manifest.id === 'graphify')?.recommended, true);
  const runtime = market.runtime;
  runtime.enable('graphify', true);
  for (let attempt = 0; attempt < 2; attempt++) {
    await assert.rejects(runtime.execute('graphify', 'build', 'test', async () => { throw new Error('test'); }));
  }
  let failedSignal: AbortSignal | undefined;
  await assert.rejects(runtime.execute('graphify', 'build', 'test', ctx => {
    failedSignal = ctx.signal;
    return new Promise<void>(resolve => ctx.signal.addEventListener('abort', () => resolve(), { once: true }));
  }, { timeoutMs: 10 }), { code: 'PLUGIN_TIMEOUT', incomplete: true });
  assert.equal(failedSignal?.aborted, true);
  await assert.rejects(runtime.execute('graphify', 'build', 'test', async () => 1), { code: 'PLUGIN_CIRCUIT_OPEN' });
  assert.equal(await runtime.execute('quiteer-plugin-feishu-tables', 'test', 'test', async () => 'available'), 'available');
  await runtime.recover('graphify').catch(error => assert.equal(error.code, 'PLUGIN_DOCTOR_FAILED'));
  assert.equal(await runtime.execute('graphify', 'build', 'test', async () => 1), 1);
});

test('pinned Graphify builds reproducibly and refreshes only in external cache',
  { skip: !realPython }, t => {
    const { cli, project, cache } = fixture(t);
    fs.writeFileSync(path.join(project, 'a.ts'), 'export function alpha() { return 1; }\n');
    fs.writeFileSync(path.join(project, 'b.ts'), "import { alpha } from './a';\nexport function beta() { return alpha(); }\n");
    fs.writeFileSync(path.join(project, 'index.ts'), "export { beta } from './b';\n// ghostReference();\n");
    fs.writeFileSync(path.join(project, 'unsupported.zzz'), 'not code');
    const env = { GRAPHIFY_OUT: project };
    const build = (full = true) => {
      const { exit, body } = cli(full ? ['build', '--full'] : ['build'], realPython, env);
      assert.equal(exit, 0, JSON.stringify(body));
      assert.ok(body.result.nodes > 0);
      return body.result;
    };
    const graphPath = path.join(cache, 'current', 'graphify-out', 'graph.json');
    const first = build();
    const graph = fs.readFileSync(graphPath, 'utf8');
    assert.ok(!graph.includes('ghostReference'));
    assert.ok(first.diagnostics.some((line: string) => line.includes('unsupported.zzz')));
    build();
    assert.deepEqual(JSON.parse(fs.readFileSync(graphPath, 'utf8')), JSON.parse(graph));
    fs.writeFileSync(path.join(project, 'a.ts'), 'export function replacement() { return 1; }\n');
    assert.equal(build(false).mode, 'incremental');
    const incremental = fs.readFileSync(graphPath, 'utf8');
    assert.match(incremental, /replacement/);
    assert.deepEqual(fs.readdirSync(project).sort(), ['a.ts', 'b.ts', 'index.ts', 'unsupported.zzz']);
  });
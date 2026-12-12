import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import {
  parseLoomPluginManifest, parsePluginDoctorChecks, PluginError, PluginRuntimeManager, PLUGIN_SECRET_MASK,
} from '@shadow/protocol';
import type { LoomPluginManifest } from '@shadow/protocol';
import { runPluginProcess } from '../src/plugins/process.js';
import { LocalPluginStorage } from '../src/plugins/storage.js';
import { PluginMarket, FEISHU_PLUGIN_ID } from '../src/plugins/market.js';
import { pluginCli, parsePluginArgs } from '../src/cli/plugin-cli.js';
import { ShadowToolchainDaemon } from '../src/daemon/daemon.js';
import { ShadowWorkspace } from '../src/workspace/shadow-workspace.js';

const manifest = {
  manifestVersion: 1, id: 'fixture', name: 'Fixture', version: '1.0.0', category: 'dev-diagnostics',
  description: 'Fixture for plugin runtime tests', tags: ['test'], recommendedForStacks: ['vue', 'flutter'],
  runtimeMode: 'external-cli', uiSurface: 'drawer', configSchema: [
    { key: 'token', label: 'Token', type: 'string', secret: true },
    { key: 'depth', label: 'Depth', type: 'number', default: 2 },
    { key: 'strict', label: 'Strict', type: 'boolean', default: false },
  ], capabilities: [{ kind: 'mcp', name: 'fixture' }],
} as const satisfies LoomPluginManifest;

function fixture(t: TestContext) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'loom-market-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const project = path.join(root, 'host');
  const config = path.join(root, 'settings');
  const cacheBase = path.join(root, 'cache');
  fs.mkdirSync(project);
  const workspace = new ShadowWorkspace(project, cacheBase);
  const cache = path.join(workspace.paths.rootDir, 'plugins');
  const storage = new LocalPluginStorage(project, cache, config);
  return { root, project, config, cache, cacheBase, storage, workspace };
}

test('plugin_list exposes all twelve bundled plugins with three dev-ops entries', async t => {
  const { workspace, config, project } = fixture(t);
  fs.writeFileSync(path.join(project, 'main.ts'), 'export {};');
  const response = await new PluginMarket(workspace, config).command({ command: 'plugin_list' });
  assert.ok(response.ok && Array.isArray(response.result));
  const ids = response.result.map(entry => entry.manifest.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(ids.length, 12);
  const devOps = response.result.filter(entry => entry.category === 'dev-ops');
  assert.deepEqual(devOps.map(entry => entry.manifest.id).sort(), ['git-safety', 'port-radar', 'sentry-observability']);
  const sentry = response.result.find(entry => entry.manifest.id === 'sentry-observability');
  assert.equal(sentry?.category, 'dev-ops');
  assert.equal(sentry.manifest.category, sentry.category);
  assert.notEqual(sentry.manifest.uiSurface, 'workspace-page');
});

const goodDoctor = async () => [{ key: 'tool', label: 'Fixture', status: 'pass' }];

test('manifest validates the three surfaces and doctor output', () => {
  assert.deepEqual(parseLoomPluginManifest(manifest), manifest);
  assert.equal(parseLoomPluginManifest({ ...manifest, uiSurface: 'toggle', configSchema: undefined }).uiSurface, 'toggle');
  assert.equal(parseLoomPluginManifest({
    ...manifest, uiSurface: 'workspace-page', workspaceRoute: { routeId: 'fixture/settings', label: 'Settings', icon: 'gear' },
  }).uiSurface, 'workspace-page');
  for (const change of [
    { uiSurface: 'workspace-page' }, { configSchema: undefined }, { id: '../outside' },
    { id: 'con' }, { version: '1.2' }, { runtimeMode: 'native' },
    { capabilities: [...manifest.capabilities, ...manifest.capabilities] },
    { configSchema: [{ ...manifest.configSchema[0], default: 'secret' }] },
  ]) {
    assert.throws(() => parseLoomPluginManifest({ ...manifest, ...change }), { code: 'INVALID_PLUGIN_MANIFEST' });
  }
  assert.throws(() => parsePluginDoctorChecks([{ key: 'x', label: 'X', status: 'ok' }]), { code: 'PLUGIN_DOCTOR_FAILED' });
});

test('categories normalize legacy, missing and custom descriptors', () => {
  for (const [category, expected] of [
    ['requirements', 'collaboration'], ['code-intel', 'ai-knowledge'], ['docs', 'ai-knowledge'],
    ['database', 'dev-diagnostics'], ['verify', 'dev-diagnostics'], ['security-ops', 'dev-ops'],
    ['collaboration', 'collaboration'], ['ai-knowledge', 'ai-knowledge'], ['dev-ops', 'dev-ops'],
    [undefined, 'dev-diagnostics'], ['third-party', 'dev-diagnostics'],
  ]) {
    assert.equal(parseLoomPluginManifest({ ...manifest, category }).category, expected);
  }
});

test('config persistence masks secrets and doctor never returns their literal values', async t => {
  const { storage, config, project } = fixture(t);
  const make = () => {
    const runtime = new PluginRuntimeManager(storage);
    runtime.register(manifest, { doctor: async ctx => [{
      key: 'tool', label: 'Tool', status: 'warn', version: '1.2.3',
      detail: `Found ${ctx.config.token}`, installCmd: 'install fixture',
    }] }, true);
    return runtime;
  };
  const runtime = make();
  const secret = 'fixture-secret-200';
  assert.equal(runtime.configSet('fixture', 'token', secret).values.token, PLUGIN_SECRET_MASK);
  assert.equal(runtime.configSet('fixture', 'depth', '-3', true).values.depth, -3);
  assert.equal(runtime.configSet('fixture', 'strict', 'true', true).values.strict, true);
  assert.throws(() => runtime.configSet('fixture', 'depth', 'NaN', true), { code: 'PLUGIN_CONFIG_INVALID' });
  assert.throws(() => runtime.configSet('fixture', 'token', PLUGIN_SECRET_MASK), { code: 'PLUGIN_CONFIG_INVALID' });
  assert.equal(make().configGet('fixture').values.token, PLUGIN_SECRET_MASK);
  const doctor = await runtime.doctor('fixture');
  assert.equal(doctor.status, 'warn');
  assert.equal(doctor.checks[0].detail, 'Found ' + PLUGIN_SECRET_MASK);
  assert.equal(doctor.checks[0].installCmd, 'install fixture');
  assert.deepEqual(runtime.list(new Set(['vue']))[0].doctor, { status: 'warn', pass: 0, warn: 1, fail: 0 });
  assert.equal(JSON.stringify(runtime.status()).includes(secret), false);
  if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(config, 'fixture.json')).mode & 0o777, 0o600);
  assert.deepEqual(fs.readdirSync(project), []);
});

test('three failures open one circuit, recover resets it and restart runs the adapter lifecycle', async t => {
  const { storage } = fixture(t);
  const runtime = new PluginRuntimeManager(storage);
  let restarts = 0;
  runtime.register(manifest, { doctor: goodDoctor, restart: async () => { restarts++; } }, true);
  runtime.register({ ...manifest, id: 'other', capabilities: [] }, { doctor: goodDoctor }, true);
  const fail = async () => { throw new Error('private plugin error'); };
  const invoke = () => runtime.execute('fixture', 'fixture', 'codex', fail);
  for (const status of ['degraded', 'degraded', 'circuit_open']) {
    await assert.rejects(invoke(), { code: 'PLUGIN_CALL_FAILED', incomplete: true });
    assert.equal(runtime.state('fixture').status, status);
  }
  assert.equal(runtime.state('fixture').consecutiveFailures, 3);
  await assert.rejects(invoke(), { code: 'PLUGIN_CIRCUIT_OPEN' });
  assert.equal(runtime.state('other').status, 'idle');
  assert.equal((await runtime.recover('fixture')).consecutiveFailures, 0);
  await assert.rejects(invoke(), { code: 'PLUGIN_CALL_FAILED' });
  await runtime.restart('fixture');
  assert.equal(restarts, 1);
  assert.equal(runtime.state('fixture').status, 'idle');
  assert.equal(runtime.enable('fixture', false).status, 'disabled');
  await assert.rejects(invoke(), { code: 'PLUGIN_DISABLED' });
  assert.equal(runtime.enable('fixture', true).status, 'idle');
  for (let i = 0; i < 55; i++) await runtime.execute('other', 'other', 'codex', async () => i);
  assert.equal(runtime.status().recentInvocations.length, 50);
  assert.ok(runtime.status().recentInvocations.every(item => item.pluginId === 'other' && item.status === 'success'));
  assert.equal(runtime.logs('fixture', 2).length, 2);
  assert.deepEqual(runtime.logs('fixture', 0), []);
  assert.equal(JSON.stringify(runtime.logs('fixture')).includes('private plugin error'), false);
});

test('real child exits and timeouts count as failures while another plugin runs', async t => {
  const { storage, root } = fixture(t);
  const script = path.join(root, 'worker.mjs');
  fs.writeFileSync(script, `
    import fs from 'node:fs';
    if (process.argv[2] === 'exit') process.exit(9);
    if (process.argv[2] === 'hang') { setTimeout(() => fs.writeFileSync('late', 'late'), 5000); }
    else fs.writeFileSync('output', 'sandbox');
  `);
  const runtime = new PluginRuntimeManager(storage, { timeoutMs: 1_200 });
  runtime.register(manifest, { doctor: goodDoctor }, true);
  runtime.register({ ...manifest, id: 'other', capabilities: [] }, { doctor: goodDoctor }, true);
  const runFixture = (id: string, mode: string) => runtime.execute(id, 'fixture', 'codex', ctx => runPluginProcess(script, [mode], ctx),
    { timeoutMs: mode === 'hang' ? 1_200 : 10_000 });
  await assert.rejects(runFixture('fixture', 'exit'), { code: 'PLUGIN_PROCESS_EXIT' });
  assert.equal(runtime.state('fixture').status, 'degraded');
  await runtime.recover('fixture');
  const hanging = assert.rejects(runFixture('fixture', 'hang'), { code: 'PLUGIN_TIMEOUT' });
  assert.equal(runtime.state('fixture').status, 'running');
  assert.throws(() => runtime.clearCache('fixture'), { code: 'PLUGIN_BUSY' });
  await runFixture('other', 'ok');
  await hanging;
  assert.equal(runtime.state('fixture').status, 'degraded');
  assert.equal(fs.readFileSync(path.join(storage.cachePath('other'), 'output'), 'utf8'), 'sandbox');
  const deadline = Date.now() + 3_000;
  for (;;) {
    try {
      await runtime.restart('fixture');
      break;
    } catch (error) {
      if (!(error instanceof PluginError) || error.code !== 'PLUGIN_BUSY' || Date.now() >= deadline) throw error;
      await delay(30);
    }
  }
  assert.equal(fs.existsSync(path.join(storage.cachePath('fixture'), 'late')), false);
  assert.equal(runtime.state('fixture').status, 'idle');
});

test('cache clear rejects escaped IDs, link ancestors and nested links', t => {
  const { storage, project } = fixture(t);
  const file = path.join(project, 'original');
  fs.writeFileSync(file, 'keep');
  assert.throws(() => storage.clearCache('../host'), { code: 'PLUGIN_STORAGE_UNSAFE' });
  const cache = storage.ensureCache('fixture');
  const link = path.join(cache, 'link');
  fs.symlinkSync(project, link, process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => storage.clearCache('fixture'), { code: 'PLUGIN_STORAGE_UNSAFE' });
  assert.throws(() => storage.ensureCache('fixture'), { code: 'PLUGIN_STORAGE_UNSAFE' });
  const removeLink = process.platform === 'win32' ? fs.rmdirSync : fs.unlinkSync;
  removeLink(link);
  fs.rmdirSync(cache);
  fs.symlinkSync(project, cache, process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => storage.clearCache('fixture'), { code: 'PLUGIN_STORAGE_UNSAFE' });
  removeLink(cache);
  fs.writeFileSync(path.join(storage.ensureCache('other'), 'output'), '123');
  assert.equal(storage.measureCache('other'), 3);
  storage.clearCache('other');
  assert.equal(storage.measureCache('other'), 0);
  assert.equal(fs.readFileSync(file, 'utf8'), 'keep');
});

test('catalog recommends one descriptor for both Web and Flutter without writing into the host', async t => {
  const { workspace, config, project } = fixture(t);
  for (const [dir, file, content] of [
    ['web', 'package.json', '{"dependencies":{"vue":"3.5.0"}}'],
    ['mobile', 'pubspec.yaml', 'dependencies:\n  flutter:\n    sdk: flutter\n'],
  ]) {
    fs.mkdirSync(path.join(project, dir));
    fs.writeFileSync(path.join(project, dir, file), content);
  }
  fs.mkdirSync(path.join(config, 'plugins', 'fixture'), { recursive: true });
  fs.writeFileSync(path.join(config, 'plugins', 'fixture', 'plugin.json'), JSON.stringify(manifest));
  const market = new PluginMarket(workspace, config);
  const list = await market.command({ command: 'plugin_list' });
  assert.ok(list.ok && Array.isArray(list.result));
  assert.deepEqual(list.result.map(item => [item.manifest.id, item.matchedStacks]), [
    ['ai-harness', []], ['context7', ['node', 'vue', 'dart', 'flutter']], ['dbhub', []], ['fixture', ['vue', 'flutter']],
    ['flutter-dart', ['flutter']], ['frontend-diagnostics', ['frontend-diagnostics']], ['git-safety', []], ['graphify', ['vue', 'flutter']],
    ['lanhu-design', []], ['port-radar', []], [FEISHU_PLUGIN_ID, []], ['sentry-observability', []], ['web-electron-verify', ['vue']],
  ]);
  assert.ok(list.result.every(item => item.category === item.manifest.category));
  assert.deepEqual(list.result.map(item => item.category), [
    'ai-knowledge', 'ai-knowledge', 'dev-diagnostics', 'dev-diagnostics', 'dev-diagnostics',
    'dev-diagnostics', 'dev-ops', 'ai-knowledge', 'collaboration', 'dev-ops', 'collaboration', 'dev-ops', 'dev-diagnostics',
  ]);
  const doctor = await market.command({ command: 'plugin_doctor', id: 'fixture' });
  assert.ok(!doctor.ok && doctor.incomplete && doctor.doctor?.checks[0].status === 'fail');
  assert.equal((await market.command({ command: 'plugin_enable', id: 'fixture' })).ok, false);
  assert.deepEqual(fs.readdirSync(project, { recursive: true }).sort(), [
    'mobile', path.join('mobile', 'pubspec.yaml'), 'web', path.join('web', 'package.json'),
  ]);
});

test('CLI speaks the live daemon protocol and reports invalid requests as JSON', async t => {
  const { project, cacheBase } = fixture(t);
  const daemon = new ShadowToolchainDaemon({ projectRoot: project, cacheBaseDir: cacheBase, enableLint: false, enableTypecheck: false, enableWatcher: false });
  await daemon.start();
  t.after(() => daemon.stop());
  const original = process.env.SHADOW_TOOLCHAIN_CACHE_DIR;
  const lines: string[] = [];
  t.mock.method(console, 'log', (line: string) => lines.push(line));
  process.env.SHADOW_TOOLCHAIN_CACHE_DIR = cacheBase;
  try {
    assert.equal(await pluginCli(['list', '--project', project, '--json']), 0);
    assert.equal(JSON.parse(lines.at(-1)!).result.find((item: any) => item.manifest.id === FEISHU_PLUGIN_ID).manifest.uiSurface, 'workspace-page');
    assert.equal(await pluginCli(['status', '--project', project, '--json']), 0);
    assert.ok(JSON.parse(lines.at(-1)!).result.plugins.some((item: any) => item.id === FEISHU_PLUGIN_ID));
    assert.equal(await pluginCli(['logs', 'absent', '--project', project, '--json']), 1);
    assert.equal(JSON.parse(lines.at(-1)!).code, 'PLUGIN_NOT_FOUND');
    assert.equal(await pluginCli(['logs', '--tail']), 1);
    assert.equal(JSON.parse(lines.at(-1)!).incomplete, true);
  } finally {
    if (original === undefined) delete process.env.SHADOW_TOOLCHAIN_CACHE_DIR;
    else process.env.SHADOW_TOOLCHAIN_CACHE_DIR = original;
  }
});

test('invalid namespaces and duplicate registrations leave the accepted plugin available', t => {
  const { storage } = fixture(t);
  const runtime = new PluginRuntimeManager(storage);
  runtime.register(manifest, { doctor: goodDoctor }, true);
  for (const candidate of [
    manifest,
    { ...manifest, id: 'other' },
    { ...manifest, id: 'other', capabilities: [{ kind: 'cli', name: 'fixture list' }] },
    { ...manifest, id: 'other', capabilities: [], navSlot: { title: 'Other', route: 'other/../fixture' } },
  ]) assert.throws(() => runtime.register(candidate, { doctor: goodDoctor }), { code: 'INVALID_PLUGIN_MANIFEST' });
  assert.equal(runtime.state('fixture').status, 'idle');
  assert.equal(runtime.has('other'), false);
});

test('one-sided conflicts block both directions; explicit switch requires all writers idle', async t => {
  const { workspace, config } = fixture(t);
  for (const [id, conflictsWith] of [['first', ['second']], ['second', []]] as const) {
    const dir = path.join(config, 'plugins', id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'plugin.json'), JSON.stringify({
      ...manifest, id, capabilities: ['reader'], conflictsWith,
      skills: [{ name: id + '_read', description: 'Read', instructions: 'Inspect the project.' }],
    }));
  }
  const market = new PluginMarket(workspace, config);
  const enable = (id: string, switchConflicts = false) => market.command({ command: 'plugin_enable', id, switchConflicts });
  assert.ok((await enable('first')).ok);
  const conflict = await enable('second');
  assert.ok(!conflict.ok && conflict.code === 'PLUGIN_CONFLICT');
  assert.deepEqual(conflict.conflicts, [{ target: 'second', enabled: 'first', reason: 'conflictsWith' }]);
  let finish!: () => void;
  const active = market.runtime.execute('first', 'task', 'test', () => new Promise<void>(resolve => { finish = resolve; }));
  while (!finish) await delay(1);
  const blocked = await enable('second', true);
  assert.ok(!blocked.ok && blocked.code === 'PLUGIN_BUSY');
  finish();
  await active;
  const switched = await market.command(parsePluginArgs(['enable', 'second', '--switch']).params);
  assert.ok(switched.ok);
  assert.equal(market.runtime.state('first').status, 'disabled');
  assert.equal(market.runtime.state('second').status, 'idle');
  assert.equal((await enable('first')).ok, false);
});

test('nested cache paths reject traversal and outside hard links', t => {
  const { storage, project } = fixture(t);
  for (const name of ['../other/file', '/tmp/file', 'C:\\absolute', 'nested/../../other', 'nested\\..\\other'])
    assert.throws(() => storage.resolveCachePath('fixture', name), { code: 'PLUGIN_STORAGE_UNSAFE' });
  assert.equal(storage.resolveCachePath('fixture', 'reports/status'), path.join(storage.cachePath('fixture'), 'reports/status'));
  const outside = path.join(project, 'keep');
  fs.writeFileSync(outside, 'keep');
  fs.linkSync(outside, path.join(storage.cachePath('fixture'), 'link'));
  assert.throws(() => storage.ensureCache('fixture'), { code: 'PLUGIN_STORAGE_UNSAFE' });
});

test('cache probe warnings never persist circuit failures or block execution', async t => {
  const { storage, project } = fixture(t);
  let probes = 0;
  const make = () => {
    const runtime = new PluginRuntimeManager(storage);
    runtime.register(manifest, { doctor: async () => { probes++; return goodDoctor(); } }, true);
    return runtime;
  };
  const first = make();
  const file = path.join(storage.ensureCache('fixture'), 'outside');
  fs.symlinkSync(project, file, process.platform === 'win32' ? 'junction' : 'dir');
  for (let i = 0; i < 3; i++) {
    for (const state of [first.status(), await first.statusAsync()]) {
      assert.equal(state.plugins[0].status, 'degraded');
      assert.equal(state.plugins[0].consecutiveFailures, 0);
      assert.equal(state.plugins[0].lastError?.code, 'PLUGIN_STORAGE_UNSAFE');
    }
  }
  if (process.platform === 'win32') fs.rmdirSync(file); else fs.unlinkSync(file);
  const next = make();
  assert.equal(next.state('fixture').status, 'idle');
  await next.doctor('fixture');
  assert.equal(probes, 1);
});

test('disabled plugins stay off during unreadable cache polls and can restart after permission repair', {
  skip: process.platform === 'win32' || process.getuid?.() === 0,
}, async t => {
  const { workspace, config, storage } = fixture(t);
  const market = new PluginMarket(workspace, config);
  const id = 'context7';
  const command = (command: string) => market.command({ command, id });
  assert.ok((await command('plugin_disable')).ok);
  const cache = storage.ensureCache(id);
  fs.chmodSync(cache, 0o100);
  try {
    for (let i = 0; i < 3; i++) {
      const list = await command('plugin_list');
      assert.ok(list.ok && Array.isArray(list.result));
      assert.equal(list.result.find(item => item.manifest.id === id).enabled, false);
      const response = await command('plugin_status');
      assert.ok(response.ok && 'plugins' in response.result);
      const state = response.result.plugins.find(item => item.id === id)!;
      assert.equal(state.enabled, false);
      assert.equal(state.status, 'disabled');
      assert.equal(state.lastError?.code, 'PLUGIN_STORAGE_ERROR');
      assert.equal(state.consecutiveFailures, 0);
    }
  } finally { fs.chmodSync(cache, 0o700); }
  assert.ok((await command('plugin_enable')).ok);
  assert.ok((await command('plugin_restart')).ok);
  assert.equal(new PluginMarket(workspace, config).runtime.state(id).status, 'idle');
});

test('a settings write failure reports unchanged state and does not start Harness sync', {
  skip: process.platform === 'win32' || process.getuid?.() === 0,
}, async t => {
  const { workspace, config } = fixture(t);
  const market = new PluginMarket(workspace, config);
  const id = 'context7';
  const enabled = await market.command({ command: 'plugin_enable', id });
  assert.deepEqual(enabled.toggle, { workspaceUpdated: true, enabled: true, harnessSync: 'not_required' });
  const settings = path.join(config, 'plugin-settings', workspace.paths.projectHash);
  fs.chmodSync(settings, 0o500);
  try {
    const failed = await market.command({ command: 'plugin_disable', id });
    assert.ok(!failed.ok && failed.code === 'PLUGIN_STORAGE_ERROR' && failed.incomplete);
    assert.deepEqual(failed.toggle, { workspaceUpdated: false, enabled: true, harnessSync: 'not_started' });
    assert.equal(market.runtime.state(id).enabled, true);
  } finally { fs.chmodSync(settings, 0o700); }
});

test('a malformed duplicate descriptor cannot shadow a bundled plugin', async t => {
  const { workspace, config } = fixture(t);
  const folder = path.join(config, 'plugins', 'context7');
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'plugin.json'), '{');
  const market = new PluginMarket(workspace, config);
  assert.ok((await market.command({ command: 'plugin_enable', id: 'context7' })).ok);
});

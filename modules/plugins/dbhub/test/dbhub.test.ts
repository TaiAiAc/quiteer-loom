import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { PLUGIN_SECRET_MASK } from '@shadow/protocol';
import { parsePluginArgs } from '../../../toolchain/src/cli/plugin-cli.js';
import { PluginMarket } from '../../../toolchain/src/plugins/market.js';
import { ShadowWorkspace } from '../../../toolchain/src/workspace/shadow-workspace.js';
import { buildBridgeArgs, probeSchema } from '../src/bridge.mjs';

const dsn = 'postgres://loom_reader:p%40ss-fixture@localhost/schema_probe?token=fixture-token';
const exposed = [dsn, 'loom_reader', 'p%40ss-fixture', 'p@ss-fixture', 'fixture-token'];

function fixture(t: TestContext) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'loom-dbhub-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const project = path.join(root, 'host');
  fs.mkdirSync(project);
  const settings = path.join(root, 'config');
  const workspace = new ShadowWorkspace(project, path.join(root, 'cache'));
  const market = new PluginMarket(workspace, settings);
  const cache = market.runtime.state('dbhub').cachePath;
  const entryDir = path.join(cache, 'runtime', 'node_modules', '@bytebase', 'dbhub');
  const command = (command: string, props: Record<string, unknown> = {}) => market.command({ command, id: 'dbhub', ...props });
  const set = (key: string, value: unknown) => command('plugin_config_set', { key, value });
  return { workspace, project, settings, cache, entryDir, market, command, set };
}

function installFixture(entryDir: string, source: string) {
  fs.mkdirSync(path.join(entryDir, 'dist'), { recursive: true });
  fs.writeFileSync(path.join(entryDir, 'package.json'), JSON.stringify({ type: 'module', version: '2.1.0' }));
  fs.writeFileSync(path.join(entryDir, 'dist', 'index.js'), source);
}

test('drawer recommends supported stacks and DB files without inspecting their contents', async t => {
  const { command, project } = fixture(t);
  fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({
    devDependencies: { '@prisma/client': '*', 'drizzle-orm': '*', typeorm: '*' },
  }));
  fs.writeFileSync(path.join(project, 'pyproject.toml'), '[project]\ndependencies = ["SQLAlchemy>=2"]\n');
  fs.writeFileSync(path.join(project, 'db.config.ts'), '');
  fs.writeFileSync(path.join(project, 'application.sqlite3'), '');
  const list = await command('plugin_list');
  assert.ok(list.ok && Array.isArray(list.result));
  const plugin = list.result.find(item => item.manifest.id === 'dbhub');
  assert.ok(plugin?.recommended);
  assert.deepEqual(plugin.matchedStacks, ['prisma', 'drizzle', 'typeorm', 'sqlalchemy', 'sqlite', 'database-config']);
  assert.equal(plugin.manifest.uiSurface, 'drawer');
});

test('doctor checks dependency and DSN status and keeps the credential in private settings', async t => {
  const { command, set, settings, project, entryDir, workspace } = fixture(t);
  const missing = await command('plugin_doctor');
  assert.ok(!missing.ok && missing.doctor);
  assert.match(missing.doctor.checks.find(check => check.key === 'dbhub')?.installCmd ?? '', /@bytebase\/dbhub@2\.1\.0/);
  assert.equal(missing.doctor.checks.find(check => check.key === 'dsn')?.status, 'warn');
  assert.equal((await set('dsn', 'bad-input:' + dsn)).ok, false);
  assert.equal((await set('dbType', 'mongo')).ok, false);
  assert.equal((await set('queryTimeoutMs', 0)).ok, false);
  assert.equal((await set('dbType', 'mysql')).ok, true);
  const saved = await set('dsn', dsn);
  assert.deepEqual(JSON.parse(JSON.stringify(saved)), { ok: true, result: { id: 'dbhub', values: {
    dbType: 'mysql', dsn: PLUGIN_SECRET_MASK, readonly: true, queryTimeoutMs: 10_000,
  } } });
  const mismatch = await command('plugin_doctor');
  assert.ok(!mismatch.ok && mismatch.doctor);
  assert.equal(mismatch.doctor.checks.find(check => check.key === 'dsn')?.status, 'fail');
  installFixture(entryDir, '');
  await set('dbType', 'postgres');
  const doctor = await command('plugin_doctor');
  const checks = doctor.ok && 'checks' in doctor.result ? doctor.result.checks : !doctor.ok ? doctor.doctor?.checks : [];
  assert.equal(checks?.find(check => check.key === 'dsn')?.status, 'pass');
  assert.equal(checks?.find(check => check.key === 'dbhub')?.status, 'pass');
  for (const output of [saved, mismatch, doctor, await command('plugin_logs'), await command('plugin_status')]) {
    assert.ok(exposed.every(secret => !JSON.stringify(output).includes(secret)));
  }
  const secretFile = path.join(settings, 'secrets', workspace.paths.projectHash, 'dbhub.json');
  assert.equal(JSON.parse(fs.readFileSync(secretFile, 'utf8')).values.dsn, dsn);
  if (process.platform !== 'win32') assert.equal(fs.statSync(secretFile).mode & 0o777, 0o600);
  assert.equal(fs.existsSync(path.join(settings, 'plugin-settings')), false);
  assert.deepEqual(fs.readdirSync(project), []);
  assert.throws(() => parsePluginArgs(['config', 'set', 'dbhub', '--key', 'dsn', '--value', dsn]), { code: 'INVALID_PLUGIN_REQUEST' });
  assert.equal(parsePluginArgs(['config', 'set', 'dbhub', '--key', 'dsn', '--stdin']).fromStdin, true);
});

test('the bridge launches with --readonly, exposes only metadata and redacts credential fragments', async t => {
  const { command, set, cache, entryDir } = fixture(t);
  const args = buildBridgeArgs('/external/dbhub/index.js', 10_000, '/external/cache/dbhub.toml');
  assert.equal(args[1], '--readonly');
  assert.ok(exposed.every(secret => !args.join(' ').includes(secret)));
  installFixture(entryDir, [
    'import assert from "node:assert/strict";',
    'import fs from "node:fs";',
    'import readline from "node:readline";',
    'const toml = fs.readFileSync(process.argv.at(-1), "utf8");',
    'assert.equal(toml.match(/\\[\\[tools\\]\\]/g).length, 1);',
    'assert.match(toml, /name = "search_objects"/);',
    'assert.ok(!toml.includes(process.env.LOOM_DBHUB_DSN));',
    'const reply = (id, result) => console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));',
    'for await (const line of readline.createInterface({ input: process.stdin })) {',
    '  const message = JSON.parse(line);',
    '  if (message.method === "initialize") reply(message.id, {',
    '    protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "fixture", version: "1" },',
    '  });',
    '  if (message.method === "tools/call") {',
    '    assert.equal(message.params.name, "search_objects");',
    '    assert.deepEqual(message.params.arguments, { object_type: "table", pattern: "app_%", detail_level: "names", limit: 100 });',
    '    const results = [{ name: "app_users", schema: "public", comment: process.env.LOOM_DBHUB_DSN },',
    '      { name: process.env.LOOM_DBHUB_DSN, schema: "p@ss-fixture" }, { name: "fixture-token" }];',
    '    reply(message.id, { content: [], structuredContent: { success: true, data: { results } } });',
    '  }',
    '}',
  ].join('\n'));
  await set('dbType', 'postgres');
  await set('dsn', dsn);
  await set('readonly', false);
  await command('plugin_enable');
  const result = await command('plugin_schema', { pattern: 'app_%' });
  assert.deepEqual(result, { ok: true, result: {
    results: [{ name: 'app_users', schema: 'public' }, { name: '********', schema: '********' }, { name: '********' }],
    truncated: false,
  } });
  assert.deepEqual(fs.readdirSync(cache), ['runtime']);
});

test('child exit opens the shared circuit and recovery admits another probe', async t => {
  const { command, set, market, entryDir } = fixture(t);
  installFixture(entryDir, 'console.error(process.env.LOOM_DBHUB_DSN); process.exit(19);');
  await set('dbType', 'postgres');
  await set('dsn', dsn);
  assert.equal((await command('plugin_schema')).ok, false);
  await command('plugin_enable');
  const failure = await command('plugin_schema');
  assert.ok(!failure.ok && failure.code === 'PLUGIN_PROCESS_EXIT' && failure.incomplete);
  assert.equal(market.runtime.state('dbhub').status, 'degraded');
  await command('plugin_schema');
  await command('plugin_schema');
  assert.equal(market.runtime.state('dbhub').status, 'circuit_open');
  const blocked = await command('plugin_schema');
  assert.ok(!blocked.ok && blocked.code === 'PLUGIN_CIRCUIT_OPEN');
  await command('plugin_recover');
  assert.equal(market.runtime.state('dbhub').status, 'idle');
  assert.ok(exposed.every(secret => !JSON.stringify([failure, blocked, market.runtime.logs('dbhub')]).includes(secret)));
});

test('the configured timeout opens the circuit while connecting', async t => {
  const { command, set, market, entryDir } = fixture(t);
  installFixture(entryDir, 'process.stdin.resume();');
  await set('dbType', 'postgres');
  await set('dsn', dsn);
  await set('queryTimeoutMs', 150);
  await command('plugin_enable');
  const result = await command('plugin_schema');
  assert.ok(!result.ok && result.code === 'PLUGIN_TIMEOUT' && result.incomplete);
  assert.equal(market.runtime.state('dbhub').status, 'degraded');
  await command('plugin_schema');
  await command('plugin_schema');
  assert.equal(market.runtime.state('dbhub').status, 'circuit_open');
});

test('real DBHub v2 returns SQLite schema without modifying the database', {
  skip: !process.env.LOOM_TEST_DBHUB_RUNTIME,
}, async t => {
  const { cache, project } = fixture(t);
  fs.mkdirSync(cache, { recursive: true });
  fs.symlinkSync(process.env.LOOM_TEST_DBHUB_RUNTIME!, path.join(cache, 'runtime'), process.platform === 'win32' ? 'junction' : 'dir');
  const { DatabaseSync } = await import('node:sqlite');
  const file = path.join(project, 'fixture database.sqlite3');
  const db = new DatabaseSync(file);
  db.exec('CREATE TABLE fixture_table (id INTEGER PRIMARY KEY)');
  db.close();
  const initial = fs.readFileSync(file);
  const database = process.platform === 'win32' ? '/' + file.replaceAll('\\', '/') : file;
  assert.deepEqual(await probeSchema({
    cachePath: cache, config: { dbType: 'sqlite', dsn: 'sqlite://' + database, queryTimeoutMs: 30_000 },
    signal: new AbortController().signal,
  }, { pattern: 'fixture_%' }), { results: [{ name: 'fixture_table', schema: 'main' }], truncated: false });
  assert.deepEqual(fs.readFileSync(file), initial);
  assert.deepEqual(fs.readdirSync(project), ['fixture database.sqlite3']);
});

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { parseLoomPluginManifest, PLUGIN_SECRET_MASK } from '@shadow/protocol';
import { PluginMarket } from '../../../toolchain/src/plugins/market.js';
import { ShadowWorkspace } from '../../../toolchain/src/workspace/shadow-workspace.js';
import { scanDependencies } from '../src/dependencies.mjs';
import { doctor } from '../src/doctor.mjs';

const manifest = parseLoomPluginManifest(JSON.parse(fs.readFileSync(new URL('../plugin.json', import.meta.url), 'utf8')));
const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));

function fixture(t: TestContext) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'loom-context7-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const project = path.join(root, 'project');
  fs.mkdirSync(project);
  return { root, project };
}

test('validates the v1 L1 manifest and optional secret', () => {
  assert.equal(manifest.id, 'context7');
  assert.equal(manifest.uiSurface, 'toggle');
  assert.equal(manifest.category, 'ai-knowledge');
  assert.equal(manifest.runtimeMode, 'mcp-bridge');
  assert.deepEqual(manifest.configSchema, [
    { key: 'CONTEXT7_API_KEY', label: 'Context7 API Key', type: 'string', secret: true, required: false },
  ]);
});

test('doctor returns copyable commands when local tools are absent', () => {
  const missing = doctor({}, { nodeVersion: '22.13.0', env: {}, lookup: () => undefined });
  assert.equal(missing.find(item => item.key === 'mcp')?.status, 'fail');
  assert.equal(missing.find(item => item.key === 'mcp')?.installCmd, 'npm i -g @upstash/context7-mcp');
  assert.equal(missing.find(item => item.key === 'cli')?.installCmd, 'npm i -g ctx7');
  const fallback = doctor({}, { nodeVersion: '20.18.0', env: {}, lookup: name => name === 'npx' ? name : undefined });
  assert.equal(fallback.find(item => item.key === 'node')?.status, 'fail');
  assert.equal(fallback.find(item => item.key === 'mcp')?.installCmd, 'npx -y @upstash/context7-mcp');
  const local = doctor({}, { nodeVersion: '20.18.1', env: {}, lookup: name => name === 'context7-mcp' ? name : undefined });
  assert.equal(local.find(item => item.key === 'mcp')?.status, 'pass');
});

test('the live market recommends plain Node, stores Context7 cache outside the project and masks secrets', async t => {
  const { root, project } = fixture(t);
  fs.writeFileSync(path.join(project, 'package.json'), '{}');
  const workspace = new ShadowWorkspace(project, path.join(root, 'cache'));
  const market = new PluginMarket(workspace, path.join(root, 'config'));
  const listed = await market.command({ command: 'plugin_list' });
  assert.ok(listed.ok && Array.isArray(listed.result));
  const context7 = listed.result.find(item => item.manifest.id === 'context7');
  assert.deepEqual(context7?.matchedStacks, ['node']);
  assert.equal(context7?.enabled, false);
  const secret = 'fixture-secret-context7';
  const saved = market.runtime.configSet('context7', 'CONTEXT7_API_KEY', secret);
  assert.equal(saved.values.CONTEXT7_API_KEY, PLUGIN_SECRET_MASK);
  const result = await market.command({ command: 'plugin_doctor', id: 'context7' });
  assert.doesNotMatch(JSON.stringify(result), new RegExp(secret));
  assert.match(JSON.stringify(result), /Configured\./);
  assert.equal(market.runtime.state('context7').cachePath, path.join(workspace.paths.rootDir, 'plugins', 'context7'));
  assert.deepEqual(fs.readdirSync(project), ['package.json']);
  const envChecks = doctor({}, { env: { CONTEXT7_API_KEY: secret }, lookup: () => undefined });
  assert.doesNotMatch(JSON.stringify(envChecks), new RegExp(secret));
});

test('scans npm, Cargo and pub declarations in deterministic order', t => {
  const { project } = fixture(t);
  fs.mkdirSync(path.join(project, 'app'));
  fs.mkdirSync(path.join(project, 'node_modules'));
  fs.writeFileSync(path.join(project, 'node_modules', 'package.json'), 'ignored');
  fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({
    dependencies: { vue: '^3.5.0', shim: 'npm:@scope/library@~2.1.0', local: 'file:../local' },
    devDependencies: { vue: '^3.4.0' },
  }));
  fs.writeFileSync(path.join(project, 'Cargo.toml'), '[workspace.dependencies]\nserde = "1"\n');
  fs.writeFileSync(path.join(project, 'app', 'Cargo.toml'),
    '[dependencies]\nserde.workspace = true\n[target."cfg(windows)".dependencies]\nrt = { package = "tokio", version = "1.2" }\n');
  fs.writeFileSync(path.join(project, 'app', 'pubspec.yaml'),
    'dependencies:\n  flutter:\n    sdk: flutter\n  http: ">=1.0.0 <2.0.0"\n');
  const result = scanDependencies(project);
  assert.deepEqual(result, scanDependencies(project));
  assert.deepEqual(result.manifests, ['Cargo.toml', 'app/Cargo.toml', 'app/pubspec.yaml', 'package.json']);
  assert.deepEqual(result.libraries.map(({ name, version }) => [name, version]), [
    ['serde', '1'], ['tokio', '1.2'], ['@scope/library', '~2.1.0'], ['local', null],
    ['vue', '^3.5.0'], ['vue', '^3.4.0'], ['flutter', null], ['http', '>=1.0.0 <2.0.0'],
  ]);
  fs.writeFileSync(path.join(project, 'package.json'), '{bad');
  const child = spawnSync(process.execPath, [cli, 'scan', '--project', project], { encoding: 'utf8' });
  assert.equal(child.status, 1);
  assert.deepEqual(JSON.parse(child.stdout), {
    ok: false, code: 'CONTEXT7_SCAN_FAILED', incomplete: true, message: 'Could not read dependency manifest: package.json',
  });
});

test('exposes the same local summary via the MCP stdio entry point', async t => {
  const { project } = fixture(t);
  fs.writeFileSync(path.join(project, 'package.json'), '{"dependencies":{"vue":"^3"}}');
  const client = new Client({ name: 'fixture', version: '1.0.0' });
  t.after(() => client.close());
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [cli, 'mcp', '--project', project] }));
  const result = await client.callTool({ name: 'context7_scan_dependencies', arguments: {} });
  assert.deepEqual(result.structuredContent, scanDependencies(project));
});

test('bridge uses the enabled project settings and starts the local MCP in its shadow cache', async t => {
  const { project, root } = fixture(t);
  const home = path.join(root, 'home');
  const cache = path.join(root, 'cache');
  const bin = path.join(root, 'bin');
  fs.mkdirSync(bin);
  const workspace = new ShadowWorkspace(project, cache);
  const market = new PluginMarket(workspace, path.join(home, '.config', 'quiteer-loom'));
  const key = 'fixture-bridge-key';
  market.runtime.configSet('context7', 'CONTEXT7_API_KEY', key);
  const cachePath = market.runtime.state('context7').cachePath;
  const script = path.join(bin, 'fixture.cjs');
  fs.writeFileSync(script, `
    const path = require('node:path');
    process.exitCode = Number(process.env.CONTEXT7_API_KEY !== ${JSON.stringify(key)}
      || process.cwd() !== ${JSON.stringify(cachePath)}
      || process.env.NPM_CONFIG_CACHE !== path.join(process.cwd(), 'npm'));
    if (!process.exitCode) console.log('bridge ready');
  `);
  if (process.platform === 'win32') {
    fs.writeFileSync(path.join(bin, 'context7-mcp.cmd'), `@"${process.execPath}" "${script}"\r\n`);
  } else {
    fs.writeFileSync(path.join(bin, 'context7-mcp'), `#!/bin/sh\nexec "${process.execPath}" "${script}"\n`, { mode: 0o700 });
  }
  const launch = () => spawnSync(process.execPath, [cli, 'bridge', '--project', project], {
    encoding: 'utf8', env: {
      ...process.env, PATH: bin, HOME: home, USERPROFILE: home, SHADOW_TOOLCHAIN_CACHE_DIR: cache,
      CONTEXT7_API_KEY: 'environment-fallback',
    },
  });
  const disabled = launch();
  assert.equal(disabled.status, 1);
  assert.equal(JSON.parse(disabled.stderr).code, 'PLUGIN_DISABLED');
  market.runtime.enable('context7', true);
  const child = launch();
  assert.equal(child.status, 0, child.stderr);
  assert.equal(child.stdout.trim(), 'bridge ready');
  assert.deepEqual(fs.readdirSync(project), []);
});

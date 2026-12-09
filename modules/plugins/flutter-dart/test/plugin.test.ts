import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { PluginMarket } from '../../../toolchain/src/plugins/market.js';
import { ShadowWorkspace } from '../../../toolchain/src/workspace/shadow-workspace.js';
import { configValues, doctor, mcpSnippet } from '../src/plugin.mjs';
import { FlutterError } from '../src/sdk.mjs';
import { inspectSession, serviceEndpoint } from '../src/vm.mjs';

const id = 'flutter-dart';
const entry = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));

function fixture(t: TestContext) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'loom-flutter-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const project = path.join(root, 'host');
  const cache = path.join(root, 'cache');
  fs.mkdirSync(project);
  const workspace = new ShadowWorkspace(project, cache);
  const market = new PluginMarket(workspace, path.join(root, 'config'));
  const cachePath = path.join(workspace.paths.rootDir, 'plugins', id);
  return { project, root, cache, cachePath, market };
}

async function listing(market: PluginMarket) {
  const response = await market.command({ command: 'plugin_list' });
  assert.ok(response.ok && Array.isArray(response.result));
  const flutter = response.result.find(item => item.manifest.id === id);
  assert.ok(flutter);
  return flutter;
}

test('market recommends the Flutter SDK dependency at root and nested pubspecs', async t => {
  const { project, market } = fixture(t);
  fs.writeFileSync(path.join(project, 'pubspec.yaml'), 'name: dart_only\n');
  const item = await listing(market);
  assert.equal(item.recommended, false);
  assert.equal(item.manifest.uiSurface, 'drawer');
  assert.equal(item.manifest.runtimeMode, 'mcp-bridge');
  const flutterSpec = 'dependencies:\n  flutter:\n    sdk: flutter\n';
  fs.writeFileSync(path.join(project, 'pubspec.yaml'), flutterSpec);
  assert.deepEqual((await listing(market)).matchedStacks, ['flutter']);
  fs.writeFileSync(path.join(project, 'pubspec.yaml'), 'name: dart_only\n');
  const nested = path.join(project, 'apps', 'mobile');
  fs.mkdirSync(nested, { recursive: true });
  fs.writeFileSync(path.join(nested, 'pubspec.yaml'), flutterSpec);
  assert.deepEqual((await listing(market)).matchedStacks, ['flutter']);
});

test('doctor reports SDK versions, selected device, MCP handshake, and VM state', async t => {
  const { project, cachePath } = fixture(t);
  const config = configValues({ targetDeviceId: 'emulator', vmServiceUri: 'http://127.0.0.1:12345/key/' });
  const context = { projectRoot: project, config, cachePath };
  const calls: string[] = [];
  const checks = await doctor(context, {
    resolve: (command: string) => command,
    run: async (command: string, args: string[], cwd: string) => {
      assert.equal(cwd, cachePath);
      calls.push([command, ...args].join(' '));
      if (command === 'dart') return { stdout: '', stderr: 'Dart SDK version: 3.12.0 (stable)' };
      if (args.includes('--version')) return { stdout: 'Flutter 3.44.0 • channel stable', stderr: '' };
      return { stdout: 'Setup notice\n[{"id":"emulator","name":"Android"},{"id":"desktop","name":"Windows"}]\n', stderr: '' };
    },
    probe: async () => ({ name: 'Dart MCP', version: '1.0.0' }),
    checkAgent: () => ({ status: 'pass', detail: 'Found Codex' }),
    session: async (uri: string, errors: boolean, device: string) => {
      assert.equal(uri, config.vmServiceUri);
      assert.equal(errors, false);
      assert.equal(device, config.targetDeviceId);
      return { isolates: [{ id: 'isolates/1' }] };
    },
  });
  assert.deepEqual(calls.toSorted(), ['dart --version', 'flutter --version', 'flutter devices --machine']);
  assert.ok(checks.every(check => check.status === 'pass'));
  assert.equal(checks[0].version, '3.44.0');
  assert.equal(checks[1].version, '3.12.0');
  assert.match(checks[2].detail, /^2 devices?/);
});

test('missing SDKs and official agent plugin produce copyable guidance', async t => {
  const { root, project, cachePath } = fixture(t);
  t.mock.method(os, 'homedir', () => root);
  const checks = await doctor({ projectRoot: project, cachePath, config: configValues({}) }, {
    resolve: () => { throw new FlutterError('SDK_NOT_FOUND', 'SDK not found.'); },
    platform: 'darwin',
  });
  const byKey = Object.fromEntries(checks.map(check => [check.key, check]));
  for (const key of ['flutter', 'dart', 'dartMcp']) {
    assert.equal(byKey[key].status, 'fail');
    assert.equal(byKey[key].installCmd, 'brew install --cask flutter');
  }
  assert.equal(byKey.agentPlugin.status, 'warn');
  assert.match(byKey.agentPlugin.installCmd, /codex plugin .*flutter\/agent-plugins/);
  assert.equal(byKey.session.status, 'warn');
});

function fakeSdk(root: string) {
  const sdk = path.join(root, 'sdk with spaces');
  fs.mkdirSync(sdk);
  fs.writeFileSync(path.join(sdk, 'fixture.mjs'), [
    'const [name, action] = process.argv.slice(2);',
    "if (action === '--version') console[name === 'dart' ? 'error' : 'log'](name === 'dart' ? 'Dart SDK version: 3.12.0' : 'Flutter 3.44.0');",
    "if (action === 'devices') console.log(JSON.stringify([{ id: 'phone', name: 'Android' }]));",
    "if (action === 'mcp-server') {",
    "  const { createInterface } = await import('node:readline');",
    "  for await (const line of createInterface({ input: process.stdin })) {",
    "    const { id, method } = JSON.parse(line);",
    "    if (method === 'initialize') console.log(JSON.stringify({ jsonrpc: '2.0', id, result: { serverInfo: { name: 'Dart MCP', version: 'fixture' }, protocolVersion: '2025-06-18', capabilities: { tools: {} } } }));",
    "    if (method === 'tools/list') console.log(JSON.stringify({ jsonrpc: '2.0', id, result: { tools: [{ name: 'get_runtime_errors' }] } }));",
    '  }',
    '}',
  ].join('\n'));
  const windows = process.platform === 'win32';
  for (const name of ['flutter', 'dart']) {
    const command = windows
      ? '@echo off\r\n"' + process.execPath + '" "%~dp0fixture.mjs" ' + name + ' %*\r\n'
      : '#!/bin/sh\nexec ' + JSON.stringify(process.execPath) + ' "$(dirname "$0")/fixture.mjs" ' + name + ' "$@"\n';
    fs.writeFileSync(path.join(sdk, name + (windows ? '.cmd' : '')), command, { mode: 0o700 });
  }
  return path.join(sdk, windows ? 'flutter.cmd' : 'flutter');
}

test('market doctor probes the SDK subprocess and cache clear stays outside host', async t => {
  const { project, root, cache, cachePath, market } = fixture(t);
  const original = path.join(project, 'pubspec.yaml');
  fs.writeFileSync(original, 'name: original\n');
  const flutterBin = fakeSdk(root);
  assert.ok((await market.command({ command: 'plugin_config_set', id, key: 'flutterBin', value: flutterBin })).ok);
  const response = await market.command({ command: 'plugin_doctor', id });
  assert.ok(response.ok, JSON.stringify(response));
  assert.equal(JSON.parse(fs.readFileSync(path.join(cachePath, 'doctor.json'), 'utf8'))
    .find((check: { key: string }) => check.key === 'dartMcp').version, 'fixture');

  const cli = spawnSync(process.execPath, [entry, 'session-status', '--project', project], {
    encoding: 'utf8', cwd: project, env: { ...process.env, SHADOW_TOOLCHAIN_CACHE_DIR: cache },
  });
  assert.equal(cli.status, 1, cli.stderr);
  assert.deepEqual(JSON.parse(cli.stdout), {
    ok: false, code: 'VM_SERVICE_NOT_CONFIGURED', incomplete: true, status: 'not-configured',
    message: 'Set vmServiceUri to the VM Service URI printed by the chosen flutter run session.',
  });
  assert.ok(fs.existsSync(path.join(cachePath, 'session-status.json')));
  const sibling = path.join(path.dirname(cachePath), 'other-plugin');
  fs.mkdirSync(sibling);
  const result = await market.command({ command: 'plugin_cache_clear', id });
  assert.ok(result.ok);
  assert.equal(fs.existsSync(cachePath), false);
  assert.equal(fs.existsSync(sibling), true);
  assert.deepEqual(fs.readdirSync(project), ['pubspec.yaml']);
  assert.equal(fs.readFileSync(original, 'utf8'), 'name: original\n');
});

test('MCP snippets use one stable server key and honor the reload preference', () => {
  const snippets = mcpSnippet({ config: configValues({ autoHotReload: false }) });
  const expected = { command: 'dart', args: ['mcp-server', '--disable', 'hot_reload'] };
  assert.deepEqual(snippets.cursor.mcpServers.dart, expected);
  assert.deepEqual(snippets.claudeCode.mcpServers.dart, expected);
  assert.deepEqual(snippets.vscode.servers.dart, { type: 'stdio', ...expected });
  assert.match(snippets.codex, /^\[mcp_servers\.dart\]/);
  assert.deepEqual(mcpSnippet({ config: configValues({}) }).gemini.mcpServers.dart.args, ['mcp-server']);
});

function useWebSocket(t: TestContext, implementation: typeof EventTarget) {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'WebSocket')!;
  Object.defineProperty(globalThis, 'WebSocket', { configurable: true, value: implementation });
  t.after(() => Object.defineProperty(globalThis, 'WebSocket', original));
}

test('VM Service selection normalizes the URI and reports disconnected sessions', async t => {
  assert.equal(serviceEndpoint('http://127.0.0.1:45678/auth=/').href, 'ws://127.0.0.1:45678/auth=/ws');
  assert.throws(() => serviceEndpoint('http://example.com:45678/auth=/'), { code: 'INVALID_VM_SERVICE_URI' });
  useWebSocket(t, class extends EventTarget {
    constructor() {
      super();
      queueMicrotask(() => this.dispatchEvent(new Event('error')));
    }
    close() {}
  });
  await assert.rejects(inspectSession('http://127.0.0.1:45678/auth=/', false, null),
    { code: 'VM_SERVICE_UNREACHABLE' });
});

test('runtime-errors uses current isolate data and redacts the VM Service token', async t => {
  useWebSocket(t, class extends EventTarget {
    constructor() {
      super();
      queueMicrotask(() => this.dispatchEvent(new Event('open')));
    }
    send(message: string) {
      const { method, id: requestId } = JSON.parse(message);
      const result = method === 'getVM' ? { type: 'VM', isolates: [{ id: 'isolates/1', name: 'main' }] }
        : { type: 'Isolate', error: { kind: 'UnhandledException', message: 'Error at /auth=/' } };
      queueMicrotask(() => this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ id: requestId, result }) })));
    }
    close() {}
  });
  assert.deepEqual(await inspectSession('http://127.0.0.1:45678/auth=/', true, null), {
    status: 'connected', coverage: 'current-unhandled-isolate-errors',
    errors: [{ isolateId: 'isolates/1', isolateName: 'main', kind: 'UnhandledException', message: 'Error at /[redacted]/' }],
  });
});

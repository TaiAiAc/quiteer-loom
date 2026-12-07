import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { TelemetrySnapshot } from '@shadow/protocol';
import { ShadowToolchainDaemon } from '../src/daemon/daemon.js';
import { IpcClient } from '../src/ipc/client.js';
import { createShadowMcpServer } from '../src/mcp/server.js';

test('IPC rejects disconnected and mismatched replies', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-ipc-client-'));
  const address = process.platform === 'win32'
    ? '\\\\.\\pipe\\' + path.basename(root)
    : path.join(root, 'client.sock');
  let reply = '{"ok":';
  const server = net.createServer(socket => socket.once('data', () => socket.end(reply)));
  try {
    await new Promise<void>((resolve, reject) => server.once('error', reject).listen(address, resolve));
    const client = new IpcClient(address);
    await assert.rejects(client.health(), /closed before a complete response/);
    reply = JSON.stringify({ id: 'unrelated', ok: true, result: {} }) + '\n';
    await assert.rejects(client.health(), /response ID mismatch/);
  } finally {
    if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('ShadowToolchainDaemon IPC Unix Socket end-to-end health and diagnostics loop', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'shadow-ipc-e2e-'));
  const hostRepo = path.join(tmpRoot, 'app');
  const cacheDir = path.join(tmpRoot, 'cache');
  fs.mkdirSync(hostRepo, { recursive: true });

  const daemon = new ShadowToolchainDaemon({
    projectRoot: hostRepo,
    cacheBaseDir: cacheDir,
    enableLint: false,
    enableTypecheck: false,
    enableWatcher: false,
  });

  await daemon.start();

  try {
    daemon.store.replaceSourceDiagnostics('ts7', [
      {
        file: 'src/main.ts',
        line: 3,
        column: 9,
        code: 'TS2304',
        message: "Cannot find name 'foo'.",
        severity: 'error',
        source: 'ts7',
      },
    ]);

    const client = new IpcClient(daemon.workspace.paths.socketPath);
    const health = await client.health();
    assert.equal(health.projectHash, daemon.workspace.paths.projectHash);
    assert.equal(health.summary.errorCount, 1);

    const diagRes = await client.getDiagnostics({ files: ['src/main.ts'] });
    assert.equal(diagRes.diagnostics.length, 1);
    assert.match(diagRes.compactText, /# src\/main\.ts \(1E\)/);
    assert.match(diagRes.compactText, /3:9 \[TS2304\] Cannot find name 'foo'\./);

    // 确认宿主目录依然 0 污染
    assert.deepEqual(fs.readdirSync(hostRepo), []);
  } finally {
    await daemon.stop();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('failed lint refresh reports incomplete over IPC and skips cached lint errors', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shadow-failed-lint-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const host = path.join(root, 'host');
  fs.mkdirSync(host);
  const daemon = new ShadowToolchainDaemon({
    projectRoot: host, cacheBaseDir: path.join(root, 'cache'),
    oxlintBinary: path.join(root, 'missing-oxlint'), enableTypecheck: false, enableWatcher: false,
  });
  await daemon.start();
  try {
    const client = new IpcClient(daemon.workspace.paths.socketPath);
    daemon.store.replaceSourceDiagnostics('oxlint', [{
      file: 'one.ts', source: 'oxlint', severity: 'error', line: 1, column: 1, code: 'old', message: 'old',
    }]);
    const files = ['one.ts'];
    const lint = await client.triggerLint({ files });
    assert.match(lint.lintFailure ?? '', /ENOENT/);
    assert.deepEqual(lint.scannedFiles, []);
    const result = await client.getDiagnostics({ files, lintFailure: lint.lintFailure });
    assert.equal(result.lintFailure, lint.lintFailure);
    assert.equal(result.summary.errorCount, 0);
    assert.match(result.compactText, /Lint incomplete/);
    assert.doesNotMatch(result.compactText, /OK: 0 diagnostics/);
  } finally {
    await daemon.stop();
  }
});

test('MCP stdio returns complete multiline todo records on request', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-mcp-todo-'));
  const host = path.join(root, 'host');
  fs.mkdirSync(host);
  const cache = path.join(root, 'cache');
  const daemon = new ShadowToolchainDaemon({ projectRoot: host, cacheBaseDir: cache,
    enableWatcher: false, enableLint: false, enableTypecheck: false });
  await daemon.start();
  const client = new Client({ name: 'qa', version: '1' });
  t.after(async () => {
    try { await client.close(); } finally {
      await daemon.stop();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: ['--import', 'tsx', fileURLToPath(new URL('../src/mcp/server.ts', import.meta.url)), '--project', host],
    env: { SHADOW_TOOLCHAIN_CACHE_DIR: cache },
  }));
  const listed = await client.listTools();
  assert.ok(listed.tools.some(tool => tool.name === 'get_diagnostics'));
  assert.ok(!listed.tools.some(tool => tool.name === 'format_files'));
  const note = '中文 😀 "A" \\first\n\n' + 'second '.repeat(30).trim();
  const html = '<p>one</p><p>two</p>';
  const ipc = new IpcClient(daemon.workspace.paths.socketPath);
  await ipc.call('add_todo', { title: 'multiline', note, contentHtml: html });
  const result = await client.callTool({ name: 'list_todos', arguments: { includeDetails: true } });
  assert.equal(result.isError, undefined);
  const records = result.structuredContent as { todos: Array<{note: string; contentHtml: string}> };
  assert.equal(records.todos[0].note, note);
  assert.equal(records.todos[0].contentHtml, html);
  assert.deepEqual(JSON.parse((result.content as Array<{text: string}>)[0].text), records);
});

test('MCP diagnostic calls and telemetry use the same filtered alerts as daemon IPC', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-mcp-telemetry-'));
  const host = path.join(root, 'host');
  fs.mkdirSync(host);
  const cache = path.join(root, 'cache');
  const daemon = new ShadowToolchainDaemon({ projectRoot: host, cacheBaseDir: cache,
    enableWatcher: false, enableLint: false, enableTypecheck: false });
  const client = new Client({ name: 'qa', version: '1' });
  t.after(async () => {
    try { await client.close(); } finally {
      await daemon.stop();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
  await daemon.start();
  const [frontend, backend] = InMemoryTransport.createLinkedPair();
  await createShadowMcpServer(host, 'codex', cache).connect(backend);
  await client.connect(frontend);

  daemon.store.replaceSourceDiagnostics('ts7', ['src/a.ts', 'src/b.ts', 'node_modules/.pnpm/lib/index.d.ts'].map(file => ({
    file, source: 'ts7', severity: 'error', line: 1, column: 1, code: 'TS2322', message: 'Type mismatch',
  })));
  for (let run = 0; run < 3; run++) {
    const diagnostics = await client.callTool({ name: 'get_diagnostics' });
    assert.equal(diagnostics.isError, false);
    assert.match((diagnostics.content as Array<{ text: string }>)[0].text, /node_modules\/\.pnpm/);
  }

  const ipc = new IpcClient(daemon.workspace.paths.socketPath);
  const snapshot = await ipc.call<TelemetrySnapshot>('get_telemetry', {});
  const result = await client.callTool({ name: 'get_telemetry' });
  assert.deepEqual(result.structuredContent, snapshot);
  assert.deepEqual(JSON.parse((result.content as Array<{ text: string }>)[0].text), snapshot);
  assert.deepEqual(snapshot.loopAlerts, [{
    file: 'src/a.ts', code: 'TS2322', message: 'Type mismatch', repeatCount: 3,
    lastCaller: 'codex', lastSeenAt: daemon.telemetry.getSnapshot(3).recentEvents[0].timestamp, affectedFileCount: 2,
  }]);

  daemon.store.removeFile('src/a.ts');
  const absoluteFile = path.join(host, 'src', 'a.ts');
  await ipc.getDiagnostics({ files: [absoluteFile], caller: 'codex' });
  const scopedSnapshot = await ipc.call<TelemetrySnapshot>('get_telemetry', {});
  assert.deepEqual(scopedSnapshot.recentEvents[0].files, [absoluteFile]);
  assert.equal(scopedSnapshot.loopAlerts[0].file, 'src/b.ts');
  assert.equal(scopedSnapshot.loopAlerts[0].affectedFileCount, 1);
});

test('an unresolved TypeScript preset leaves IPC online and strict diagnostics unavailable', async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-missing-preset-'));
  const repo = path.join(tmp, 'app');
  fs.mkdirSync(repo);
  fs.writeFileSync(path.join(repo, 'tsconfig.json'), '{"extends":"absent-preset-qa"}');
  const daemon = new ShadowToolchainDaemon({ projectRoot: repo, cacheBaseDir: path.join(tmp, 'cache'),
    enableLint: false, enableWatcher: false });
  t.after(async () => { await daemon.stop(); fs.rmSync(tmp, {recursive:true, force:true}); });
  await daemon.start();
  const client = new IpcClient(daemon.workspace.paths.socketPath);
  const health = await client.health();
  assert.equal(health.engines.typecheck.status, 'error');
  const diagnostics = await client.getDiagnostics({ fresh: true });
  assert.equal(diagnostics.typecheckFreshness?.status, 'checker_unavailable');
  assert.match(diagnostics.compactText, /absent-preset-qa/);
});

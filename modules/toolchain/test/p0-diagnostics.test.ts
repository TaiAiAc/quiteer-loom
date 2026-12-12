import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { createRequire } from 'node:module';
import type { TelemetrySnapshot } from '@shadow/protocol';
import { ShadowToolchainDaemon } from '../src/daemon/daemon.js';
import { IpcClient } from '../src/ipc/client.js';

const tsc = createRequire(import.meta.url).resolve('typescript/lib/tsc.js');

async function fixture(t: TestContext, files: Record<string, string>, lint = false) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-p0-'));
  const project = path.join(root, 'app');
  for (const [name, text] of Object.entries(files)) {
    const file = path.join(project, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
  const oxlint = path.join(root, 'lint');
  const release = path.join(root, 'release');
  if (lint) fs.writeFileSync(oxlint, `#!${process.execPath}
const timer = setInterval(() => {
  if (!require('fs').existsSync(${JSON.stringify(release)})) return;
  clearInterval(timer);
  console.log(JSON.stringify([{filename:'index.ts',severity:'error',message:'lint failed'}]));
}, 20);`, { mode: 0o700 });
  const daemon = new ShadowToolchainDaemon({
    projectRoot: project, cacheBaseDir: path.join(root, 'cache'), enableWatcher: false,
    enableLint: lint, oxlintBinary: oxlint, ts7Binary: path.join(root, 'missing'), vueTscBinary: tsc,
  });
  t.after(async () => {
    await daemon.stop();
    fs.rmSync(root, { recursive: true, force: true });
  });
  await daemon.start();
  const client = new IpcClient(daemon.workspace.paths.socketPath, { timeoutMs: 25_000 });
  const ready = async () => (await client.call<TelemetrySnapshot>('get_telemetry')).acceptanceReady;
  return { project, client, ready, release };
}

test('#173 reading context cannot certify a failed checker', async t => {
  const { client, ready } = await fixture(t, {
    'tsconfig.json': '{"extends":"./missing.json"}', 'index.ts': 'const n: number = "bad";',
  });
  await client.call('get_project_context');
  assert.equal(await ready(), false);
  assert.equal((await client.getDiagnostics({ fresh: true })).typecheckFreshness?.status, 'checker_unavailable');
});

test('#183 missing Node reference cannot certify the renderer alone', async t => {
  const { client, ready } = await fixture(t, {
    'tsconfig.json': '{"include":["view.ts"],"references":[{"path":"./tsconfig.node.json"}]}',
    'view.ts': 'export const n = 1;',
  });
  const result = await client.getDiagnostics({ fresh: true });
  assert.equal(result.typecheckFreshness?.status, 'checker_unavailable');
  assert.match(result.compactText, /tsconfig.node.json/);
  assert.equal(await ready(), false);
});

test('#183 all referenced programs contribute errors, coverage and acceptance', async t => {
  const { client, project, ready } = await fixture(t, {
    'tsconfig.json': '{"include":["render"],"references":[{"path":"./tsconfig.node.json"}]}',
    'tsconfig.node.json': '{"compilerOptions":{"composite":true},"include":["main"]}',
    'render/view.ts': 'export const n: number = 1;',
    'main/entry.ts': 'export const n: number = "bad";',
  });
  for (const files of [undefined, ['main/entry.ts'], ['main/entry.ts', 'render/view.ts']]) {
    const result = await client.getDiagnostics({ fresh: true, files });
    assert.equal(result.typecheckFreshness?.status, 'complete', result.compactText);
    assert.deepEqual(result.diagnostics.map(d => [d.file, d.code]), [['main/entry.ts', 'TS2322']]);
    assert.equal(await ready(), false);
  }
  fs.writeFileSync(path.join(project, 'main/entry.ts'), 'export const n: number = 2;');
  const clean = await client.getDiagnostics({ fresh: true });
  assert.equal(clean.typecheckFreshness?.status, 'complete', clean.compactText);
  assert.equal(clean.summary.errorCount, 0);
  assert.equal(await ready(), true);
  fs.writeFileSync(path.join(project, 'render/view.ts'), 'export const n: number = "bad";');
  assert.equal(await ready(), false);
  const renderer = await client.getDiagnostics({ fresh: true });
  assert.equal(renderer.typecheckFreshness?.status, 'complete', renderer.compactText);
  assert.deepEqual(renderer.diagnostics.map(d => [d.file, d.code]), [['render/view.ts', 'TS2322']]);
});

test('#184 project fresh waits for the initial lint and fails closed on timeout',
  { skip: process.platform === 'win32' }, async t => {
    const { client, release, ready } = await fixture(t, {
      'tsconfig.json': '{"include":["index.ts"]}', 'index.ts': 'export const n = 1;',
    }, true);
    const typed = await client.getDiagnostics({ fresh: true, sources: ['vue-tsc'] });
    assert.equal(typed.typecheckFreshness?.status, 'complete', typed.compactText);
    const pending = await client.getDiagnostics({ fresh: true, freshTimeoutMs: 30 });
    assert.match(pending.lintFailure ?? '', /no current full scan/);
    assert.doesNotMatch(pending.compactText, /OK: 0 diagnostics/);
    assert.equal(await ready(), false);
    const waiting = client.getDiagnostics({ fresh: true });
    const timer = setTimeout(() => fs.writeFileSync(release, ''), 100);
    t.after(() => clearTimeout(timer));
    const result = await waiting;
    assert.equal(result.lintFailure, undefined);
    assert.equal(result.summary.errorCount, 1);
    assert.equal(result.diagnostics[0].source, 'oxlint');
  });

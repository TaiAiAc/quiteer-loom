import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { createRequire } from 'node:module';
import type { GetDiagnosticsParams, TelemetrySnapshot } from '@shadow/protocol';
import { ShadowToolchainDaemon } from '../src/daemon/daemon.js';
import { IpcClient } from '../src/ipc/client.js';

const tsc = createRequire(import.meta.url).resolve('typescript/lib/tsc.js');

async function fixture(t: TestContext, files: Record<string, string>, lint = false, enableWatcher = false) {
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
    projectRoot: project, cacheBaseDir: path.join(root, 'cache'), enableWatcher,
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

test('#172 severity and source filters retain a loop warning until the error disappears', async t => {
  const { project, client } = await fixture(t, {
    'tsconfig.json': '{}', 'index.ts': 'const n: number = "bad";',
  });
  const alerts = async () => (await client.call<TelemetrySnapshot>('get_telemetry')).loopAlerts;
  for (let i = 0; i < 3; i++) {
    assert.equal((await client.getDiagnostics({ fresh: true })).summary.errorCount, 1);
  }
  assert.equal((await alerts()).length, 1);
  for (const view of [{ severities: ['warning'] }, { sources: ['oxlint'] }] satisfies GetDiagnosticsParams[]) {
    const result = await client.getDiagnostics({ ...view, fresh: true });
    assert.deepEqual(result.diagnostics, []);
    assert.equal((await alerts())[0]?.code, 'TS2322');
    const snapshot = await client.call<TelemetrySnapshot>('get_telemetry');
    assert.equal(snapshot.recentEvents[0].status, 'loop-warning');
    assert.equal(snapshot.recentEvents[0].errorCount, 1);
  }
  fs.writeFileSync(path.join(project, 'index.ts'), 'const n: number = 1;');
  const fixed = await client.getDiagnostics({ fresh: true, severities: ['warning'] });
  assert.equal(fixed.typecheckFreshness?.status, 'complete');
  assert.deepEqual(await alerts(), []);
});

test('#181 an imported JSON save invalidates project and consumer freshness', async t => {
  const { project, client, ready } = await fixture(t, {
    'tsconfig.json': '{"compilerOptions":{"module":"commonjs","resolveJsonModule":true,"esModuleInterop":true}}',
    'index.ts': 'import data from "./data.json"; const n: number = data.value;',
    'data.json': '{"value":1}',
  });
  assert.equal((await client.getDiagnostics({ fresh: true })).summary.errorCount, 0);
  assert.equal(await ready(), true);
  fs.writeFileSync(path.join(project, 'data.json'), '{"value":"bad"}');
  assert.equal(await ready(), false);
  for (const files of [undefined, ['index.ts']]) {
    const result = await client.getDiagnostics({ fresh: true, files });
    assert.equal(result.typecheckFreshness?.status, 'complete', result.compactText);
    assert.deepEqual(result.diagnostics.map(d => d.code), ['TS2322']);
  }
  fs.writeFileSync(path.join(project, 'data.json'), '{"value":2}');
  const clean = await client.getDiagnostics({ fresh: true, files: ['index.ts'] });
  assert.equal(clean.typecheckFreshness?.status, 'complete', clean.compactText);
  assert.equal(clean.summary.errorCount, 0);
});

test('#226 fresh rebuilds a nested solution before accepting its new reference', async t => {
  const { project, client, ready } = await fixture(t, {
    'tsconfig.json': '{"files":[],"references":[{"path":"tools"}]}',
    'tools/tsconfig.json': '{"files":[],"references":[{"path":"./first"}]}',
    'tools/first/tsconfig.json': '{}', 'tools/first/index.ts': 'export const n = 1;',
    'tools/second/tsconfig.json': '{}', 'tools/second/index.ts': 'export const n: number = "bad";',
  }, false, true);
  const initial = await client.getDiagnostics({ fresh: true });
  assert.equal(initial.typecheckFreshness?.status, 'complete', initial.compactText);
  assert.equal(await ready(), true);
  fs.writeFileSync(path.join(project, 'tools/tsconfig.json'),
    '{"files":[],"references":[{"path":"./first"},{"path":"./second"}]}');
  assert.equal(await ready(), false);
  for (const files of [undefined, ['tools/second/index.ts']]) {
    const result = await client.getDiagnostics({ fresh: true, files });
    assert.equal(result.typecheckFreshness?.status, 'complete', result.compactText);
    assert.deepEqual(result.diagnostics.map(d => [d.file, d.code]), [['tools/second/index.ts', 'TS2322']]);
    assert.equal(await ready(), false);
  }
});

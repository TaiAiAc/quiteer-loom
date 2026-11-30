import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ShadowToolchainDaemon } from '../src/daemon/daemon.js';
import { IpcClient } from '../src/ipc/client.js';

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

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ShadowToolchainDaemon } from '../src/daemon/daemon.js';
import { IpcClient } from '../src/ipc/client.js';
import { acquireFileLocks } from '../../../plugins/git-safety/src/file-locks.js';
import { ShadowWorkspace } from '../src/workspace/shadow-workspace.js';

function fixture(t: { after(fn: () => void): void }) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-v2-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const root = path.join(temp, '宿主 project');
  fs.mkdirSync(root);
  return { root, cache: path.join(temp, 'cache') };
}

test('a competing daemon cannot replace the socket serving an active lease', async t => {
  const { root, cache } = fixture(t);
  const options = { projectRoot: root, cacheBaseDir: cache, enableLint: false, enableTypecheck: false };
  const owner = new ShadowToolchainDaemon(options);
  await owner.start();
  try {
    const client = new IpcClient(owner.workspace.paths.socketPath);
    await client.call('acquire_file_locks', { sessionId: 'A', files: ['file.ts'] });
    await assert.rejects(new ShadowToolchainDaemon(options).start(), /lock/i);
    const result = await client.call<{ok: boolean}>('acquire_file_locks', { sessionId: 'B', files: ['file.ts'] });
    assert.equal(result.ok, false);
  } finally { await owner.stop(); }
});

test('restarting a daemon restores health without exposing retired project runners', async t => {
  const { root, cache } = fixture(t);
  const daemon = new ShadowToolchainDaemon({ projectRoot: root, cacheBaseDir: cache,
    enableLint: false, enableTypecheck: false });
  await daemon.start();
  await daemon.stop();
  await daemon.start();
  try {
    const client = new IpcClient(daemon.workspace.paths.socketPath);
    const health = await client.call<{ projectHash: string }>('health');
    assert.equal(health.projectHash, daemon.workspace.paths.projectHash);
    for (const method of ['run_shadow_build', 'start_shadow_dev', 'stop_shadow_dev', 'get_runtime_logs']) {
      // Simulate an older client sending a method removed from the current protocol.
      await assert.rejects(client.call(method as Parameters<typeof client.call>[0]), /Unsupported IPC method/);
    }
  } finally { await daemon.stop(); }
});

test('malformed lease data blocks acquisition and is preserved', t => {
  const { root, cache } = fixture(t);
  const ws = new ShadowWorkspace(root, cache);
  ws.ensureInitialized();
  const file = path.join(ws.paths.rootDir, 'locks.json');
  fs.writeFileSync(file, '[{"file":"incomplete"}]');
  assert.throws(() => acquireFileLocks(ws, { sessionId: 'A', caller: 'test', files: ['a'] }));
  assert.equal(fs.readFileSync(file, 'utf8'), '[{"file":"incomplete"}]');
});

test('a cache located under the project is rejected before initialization', t => {
  const { root } = fixture(t);
  assert.throws(() => new ShadowWorkspace(root, path.join(root, 'cache')), /outside/);
  assert.deepEqual(fs.readdirSync(root), []);
});

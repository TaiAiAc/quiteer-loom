import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { ShadowToolchainDaemon } from '../src/daemon/daemon.js';
import { prepareShadowCommand } from '../src/engines/shadow-config.js';
import { IpcClient } from '../src/ipc/client.js';
import { acquireFileLocks } from '../src/tools/file-locks.js';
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

test('restarting a module reopens its engine controller', async t => {
  const { root, cache } = fixture(t);
  const daemon = new ShadowToolchainDaemon({ projectRoot: root, cacheBaseDir: cache,
    enableLint: false, enableTypecheck: false });
  await daemon.start();
  await daemon.stop();
  await daemon.start();
  try {
    const client = new IpcClient(daemon.workspace.paths.socketPath);
    await assert.rejects(client.call('run_shadow_build'), /Project dependency is missing: vite/);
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

test('async Vite config keeps host settings and redirects output, cache and server', async t => {
  const { root, cache } = fixture(t);
  const pkg = path.join(root, 'node_modules/vite');
  fs.mkdirSync(pkg, { recursive: true });
  fs.mkdirSync(cache);
  fs.writeFileSync(path.join(pkg,'package.json'), JSON.stringify({name:'vite',bin:{vite:'cli.js'}}));
  fs.writeFileSync(path.join(pkg,'cli.js'), '');
  fs.writeFileSync(path.join(root,'vite.config.mjs'), "export default async ({mode})=>({base:'/app/',define:{mode},build:{outDir:'dist',sourcemap:true},server:{port:1}})");
  const { args } = prepareShadowCommand(root, cache, false, 4567);
  const config = args[args.indexOf('--config') + 1];
  const resolved = await (await import(pathToFileURL(config).href)).default({mode:'qa'});
  assert.equal(resolved.build.outDir, path.join(cache,'build-out'));
  assert.equal(resolved.cacheDir, path.join(cache,'vite-cache'));
  assert.equal(resolved.build.sourcemap, true);
  assert.equal(resolved.define.mode, 'qa');
  assert.equal(resolved.server.port, 4567);
  assert.equal(resolved.server.strictPort, true);
  assert.equal(fs.existsSync(path.join(root,'dist')), false);
});

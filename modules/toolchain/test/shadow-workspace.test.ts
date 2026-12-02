import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ShadowWorkspace, computeProjectHash } from '../src/workspace/shadow-workspace.js';

test('ShadowWorkspace isolates all generated files outside the host repo', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'shadow-ws-test-'));
  const hostRepo = path.join(tmpRoot, 'host-app');
  const cacheDir = path.join(tmpRoot, 'cache');
  fs.mkdirSync(hostRepo, { recursive: true });

  const ws = new ShadowWorkspace(hostRepo, cacheDir);
  const meta = ws.ensureInitialized();

  assert.equal(ws.paths.projectHash, computeProjectHash(hostRepo));
  assert.equal(ws.paths.projectHash.length, 16);
  assert.ok(fs.existsSync(ws.paths.configDir));
  assert.ok(!fs.existsSync(path.join(ws.paths.rootDir, 'build')));
  assert.ok(!fs.existsSync(path.join(ws.paths.rootDir, 'runtime')));
  assert.equal(meta.projectRoot, ws.paths.projectRoot);

  // 确认宿主项目目录完全保持干净，零写入
  assert.deepEqual(fs.readdirSync(hostRepo), []);

  // PID 读写与清理
  ws.writePid(12345);
  assert.equal(ws.readPid(), 12345);
  ws.clearPid();
  assert.equal(ws.readPid(), null);

  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { IpcClient } from '../src/ipc/client.js';
import { ShadowWorkspace } from '../src/workspace/shadow-workspace.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const toolchainRoot = path.resolve(here, '..');
const distCli = path.join(toolchainRoot, 'dist/cli/daemon-cli.js');
const srcCli = path.join(toolchainRoot, 'src/cli/daemon-cli.ts');

function daemonLaunch(): { command: string; prefix: string[] } {
  if (fs.existsSync(distCli)) {
    return { command: process.execPath, prefix: [distCli] };
  }
  return { command: process.execPath, prefix: ['--import', 'tsx', srcCli] };
}

function spawnDaemon(project: string, cacheDir: string, logDir: string, index: number): ChildProcess {
  const { command, prefix } = daemonLaunch();
  const out = fs.openSync(path.join(logDir, `d${index}.out`), 'w');
  const err = fs.openSync(path.join(logDir, `d${index}.err`), 'w');
  return spawn(command, [...prefix, 'start', '--project', project, '--cache-dir', cacheDir], {
    cwd: toolchainRoot,
    env: { ...process.env, HOME: cacheDir, USERPROFILE: cacheDir },
    stdio: ['ignore', out, err],
  });
}

async function waitFor(fn: () => Promise<boolean> | boolean, timeoutMs: number): Promise<boolean> {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if (await fn()) return true;
    await new Promise((r) => setTimeout(r, 30));
  }
  return false;
}

async function liveDaemonCount(project: string, cacheDir: string): Promise<{ pids: number[]; healthPid: number | null }> {
  const marker = `--project ${project}`;
  const pids: number[] = [];
  for (const dir of fs.readdirSync('/proc')) {
    if (!/^\d+$/.test(dir)) continue;
    try {
      const cmd = fs.readFileSync(`/proc/${dir}/cmdline`, 'utf8').replace(/\0/g, ' ');
      if (cmd.includes('daemon-cli') && cmd.includes('start') && cmd.includes(project)) {
        pids.push(Number(dir));
      }
    } catch {
      // gone
    }
  }
  const ws = new ShadowWorkspace(project, cacheDir);
  const client = new IpcClient(ws.paths.socketPath);
  let healthPid: number | null = null;
  try {
    const health = await client.health();
    healthPid = health.pid;
  } catch {
    healthPid = null;
  }
  return { pids, healthPid };
}

test('concurrent start of the same workspace yields one live daemon, verified over IPC', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-singleton-'));
  const project = path.join(root, 'app');
  const cacheDir = path.join(root, 'cache');
  const logs = path.join(root, 'logs');
  fs.mkdirSync(project);
  fs.mkdirSync(logs);
  t.after(() => {
    for (const pid of fs.readdirSync('/proc')) {
      if (!/^\d+$/.test(pid)) continue;
      try {
        const cmd = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8');
        if (cmd.includes(project) && cmd.includes('daemon-cli')) {
          process.kill(Number(pid), 'SIGTERM');
        }
      } catch {
        // ignore
      }
    }
    fs.rmSync(root, { recursive: true, force: true });
  });

  const children: ChildProcess[] = [];
  for (let i = 0; i < 8; i += 1) {
    children.push(spawnDaemon(project, cacheDir, logs, i));
  }

  const ok = await waitFor(async () => {
    const { healthPid } = await liveDaemonCount(project, cacheDir);
    return healthPid !== null;
  }, 10_000);
  assert.equal(ok, true, 'IPC health should become available');

  // Settle, then observe OS tree + serving PID
  await new Promise((r) => setTimeout(r, 400));
  const after = await liveDaemonCount(project, cacheDir);
  assert.equal(after.pids.length, 1, `expected one live daemon, got ${after.pids.join(',')}`);
  assert.equal(after.healthPid, after.pids[0]);

  const ws = new ShadowWorkspace(project, cacheDir);
  const client = new IpcClient(ws.paths.socketPath);
  await client.shutdown();
  await waitFor(async () => (await liveDaemonCount(project, cacheDir)).pids.length === 0, 5_000);
  const leftover = await liveDaemonCount(project, cacheDir);
  assert.equal(leftover.pids.length, 0, `stop left processes: ${leftover.pids.join(',')}`);
  assert.equal(leftover.healthPid, null);

  for (const child of children) {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGTERM');
    }
  }
});

test('two workspaces can run side by side (not a machine-wide singleton)', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-twows-'));
  const a = path.join(root, 'app-a');
  const b = path.join(root, 'app-b');
  const cache = path.join(root, 'cache');
  const logs = path.join(root, 'logs');
  fs.mkdirSync(a);
  fs.mkdirSync(b);
  fs.mkdirSync(logs);
  t.after(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  const ca = spawnDaemon(a, cache, logs, 0);
  const cb = spawnDaemon(b, cache, logs, 1);
  t.after(() => {
    ca.kill('SIGTERM');
    cb.kill('SIGTERM');
  });

  const ok = await waitFor(async () => {
    const ha = await liveDaemonCount(a, cache);
    const hb = await liveDaemonCount(b, cache);
    return ha.healthPid !== null && hb.healthPid !== null;
  }, 10_000);
  assert.equal(ok, true);
  const ha = await liveDaemonCount(a, cache);
  const hb = await liveDaemonCount(b, cache);
  assert.equal(ha.pids.length, 1);
  assert.equal(hb.pids.length, 1);
  assert.notEqual(ha.healthPid, hb.healthPid);

  await new IpcClient(new ShadowWorkspace(a, cache).paths.socketPath).shutdown();
  await new IpcClient(new ShadowWorkspace(b, cache).paths.socketPath).shutdown();
});

test('stale socket leftover after interrupted start can restart cleanly', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-stale-'));
  const project = path.join(root, 'app');
  const cacheDir = path.join(root, 'cache');
  const logs = path.join(root, 'logs');
  fs.mkdirSync(project);
  fs.mkdirSync(logs);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const first = spawnDaemon(project, cacheDir, logs, 0);
  const started = await waitFor(async () => (await liveDaemonCount(project, cacheDir)).healthPid !== null, 10_000);
  assert.equal(started, true);
  first.kill('SIGKILL');
  await new Promise((r) => setTimeout(r, 200));

  const ws = new ShadowWorkspace(project, cacheDir);
  // Leave a stale socket/pid if the kill dropped them without cleanup
  if (!fs.existsSync(ws.paths.socketPath) && process.platform !== 'win32') {
    fs.mkdirSync(ws.paths.rootDir, { recursive: true });
    fs.writeFileSync(ws.paths.socketPath, 'stale');
  }
  fs.mkdirSync(ws.paths.rootDir, { recursive: true });
  fs.writeFileSync(ws.paths.pidFilePath, '999999\n');

  const second = spawnDaemon(project, cacheDir, logs, 1);
  t.after(() => second.kill('SIGTERM'));
  const ok = await waitFor(async () => (await liveDaemonCount(project, cacheDir)).healthPid !== null, 10_000);
  assert.equal(ok, true);
  const after = await liveDaemonCount(project, cacheDir);
  assert.equal(after.pids.length, 1);
  assert.equal(after.healthPid, after.pids[0]);
  await new IpcClient(ws.paths.socketPath).shutdown();
});

import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { PluginListItem, PluginRuntimeState } from '@shadow/protocol';
import { ShadowToolchainDaemon } from '../src/daemon/daemon.js';
import { IpcClient } from '../src/ipc/client.js';

test('dev-ops plugins share market activation with Git snapshot and lock IPC', async t => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-devops-'));
  const home = path.join(base, 'home');
  const project = path.join(base, 'project');
  fs.mkdirSync(home);
  fs.mkdirSync(project);
  t.mock.method(os, 'homedir', () => home);
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));

  const git = (...args: string[]) => execFileSync('git', ['-C', project, ...args], { encoding: 'utf8' }).trim();
  git('init', '-q');
  fs.writeFileSync(path.join(project, 'entry.txt'), 'tracked');
  git('add', 'entry.txt');
  git('-c', 'user.name=QA', '-c', 'user.email=qa@example.invalid', 'commit', '-qm', 'fixture');
  const head = git('rev-parse', 'HEAD');
  const daemon = new ShadowToolchainDaemon({ projectRoot: project, cacheBaseDir: path.join(base, 'cache'),
    enableLint: false, enableTypecheck: false, enableWatcher: false });

  try {
    await daemon.start();
    const ipc = new IpcClient(daemon.workspace.paths.socketPath);
    const command = async <T>(name: string, id?: string) => {
      const reply = await ipc.call<{ ok: boolean; result: T }>('plugin_command', { command: 'plugin_' + name, id });
      assert.ok(reply.ok, JSON.stringify(reply));
      return reply.result;
    };
    const list = await command<PluginListItem[]>('list');
    assert.equal(list.length, 12);
    assert.equal(new Set(list.map(item => item.manifest.id)).size, 12);
    for (const id of ['port-radar', 'git-safety']) {
      const plugin = list.find(item => item.manifest.id === id);
      assert.equal(plugin?.category, 'dev-ops');
      const capabilities = plugin?.manifest.capabilities?.filter(cap => typeof cap !== 'string') ?? [];
      const names = (kind: string) => capabilities.filter(cap => cap.kind === kind).map(cap => cap.name).sort();
      if (id === 'port-radar') {
        assert.deepEqual(names('cli'), ['port-radar ports kill', 'port-radar ports list']);
      } else {
        assert.deepEqual(names('cli'), ['git-safety locks', 'git-safety overlaps', 'git-safety snapshot']);
        assert.ok(names('mcp').includes('git-safety_create_snapshot'));
        assert.deepEqual(names('hook'), ['loom guard']);
      }
      assert.equal(plugin?.enabled, true);
      assert.equal((await command<PluginRuntimeState>('disable', id)).status, 'disabled');
      assert.equal((await command<PluginRuntimeState>('enable', id)).status, 'idle');
    }
    assert.equal((await command<{ status: string }>('doctor', 'git-safety')).status, 'pass');

    const settings = path.join(home, '.config', 'quiteer-loom', 'plugin-settings', daemon.workspace.paths.projectHash);
    const counter = path.join(settings, 'git-safety.failures');
    fs.writeFileSync(counter, '3');
    await assert.rejects(ipc.call('list_file_locks', {}), /circuit is open/);
    assert.equal((await command<PluginRuntimeState>('recover', 'git-safety')).consecutiveFailures, 0);
    assert.equal(fs.readFileSync(counter, 'utf8').trim(), '0');

    const legacy = path.join(daemon.workspace.paths.rootDir, 'locks.json');
    fs.writeFileSync(legacy, JSON.stringify([{ file: 'legacy', sessionId: 'prior', caller: 'test', expiresAt: Date.now() + 60000 }]));
    const migrated = await ipc.call<{ locks: unknown[] }>('list_file_locks', {});
    assert.equal(migrated.locks.length, 1);
    assert.equal(fs.existsSync(legacy), false);
    const gitCache = path.join(daemon.workspace.paths.rootDir, 'plugins', 'git-safety');
    assert.ok(fs.existsSync(path.join(gitCache, 'locks.json')));
    await ipc.call('release_file_locks', { sessionId: 'prior' });
    const lock = { caller: 'codex', sessionId: 'owner', files: ['entry.txt'] };
    assert.equal((await ipc.call<{ ok: boolean }>('acquire_file_locks', lock)).ok, true);
    await command('cache_clear', 'git-safety');
    const conflict = await ipc.call<{ ok: boolean; compactText: string }>('acquire_file_locks', { ...lock, sessionId: 'other' });
    assert.equal(conflict.ok, false);
    assert.match(conflict.compactText, /BLOCKED/);

    const before = git('for-each-ref', '--format=%(refname)', 'refs/quiteer-snapshots');
    assert.equal(before, '');
    await command('disable', 'git-safety');
    for (const method of ['create_snapshot', 'list_file_locks', 'check_file_locks',
      'acquire_file_locks', 'release_file_locks', 'scan_branch_overlaps'] as const) {
      await assert.rejects(() => ipc.call(method, { ...lock, label: 'blocked' }), /停用 Git 安全插件/);
    }
    assert.equal(git('for-each-ref', '--format=%(refname)', 'refs/quiteer-snapshots'), before);

    await command('enable', 'git-safety');
    assert.equal((await ipc.call<{ ok: boolean }>('acquire_file_locks', { ...lock, sessionId: 'other' })).ok, false);
    assert.equal((await ipc.call<{ locks: unknown[] }>('release_file_locks', { sessionId: 'owner' })).locks.length, 0);
    const snapshot = await ipc.call<{ refName: string; sha: string; fullSha: string; untrackedOmitted: boolean }>('create_snapshot', { label: 'fixture' });
    assert.match(snapshot.refName, /^refs\/quiteer-snapshots\//);
    assert.equal(snapshot.fullSha, head);
    assert.equal(snapshot.sha, head.slice(0, 7));
    assert.equal(snapshot.untrackedOmitted, false);
    assert.equal(git('rev-parse', snapshot.refName), head);
    assert.equal(git('status', '--porcelain', '--untracked-files=all', '--ignored'), '');
  } finally {
    await daemon.stop();
  }
});

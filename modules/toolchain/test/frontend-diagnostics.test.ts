import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import type { PluginListItem, PluginStatusResult } from '@shadow/protocol';
import { OxlintEngine, parseOxlintJsonOutput } from '../../plugins/frontend-diagnostics/src/oxlint-engine.js';
import { ShadowToolchainDaemon } from '../src/daemon/daemon.js';
import { DiagnosticsStore } from '../src/diagnostics/store.js';
import { IpcClient } from '../src/ipc/client.js';
import { ShadowWorkspace } from '../src/workspace/shadow-workspace.js';

function fixture(t: TestContext) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-frontend-'));
  const project = path.join(tmp, 'host');
  fs.mkdirSync(project);
  const cache = path.join(tmp, 'cache');
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  return { project, cache };
}

function report(files: string[]) {
  return {
    stdout: JSON.stringify({
      diagnostics: files.map(filename => ({ filename, message: 'Unexpected debugger', severity: 'error', code: 'no-debugger' })),
    }),
    stderr: '',
  };
}

for (const { title, oldFull, newFile, expected } of [
  { title: 'keeps a newly introduced error', oldFull: [], newFile: ['entry.ts'], expected: ['entry.ts'] },
  { title: 'does not resurrect a removed error', oldFull: ['entry.ts'], newFile: [], expected: [] },
  { title: 'applies non-overlapping files from the full report', oldFull: ['entry.ts', 'other.ts'], newFile: [], expected: ['other.ts'] },
]) {
  test(`#205 late full Oxlint run ${title}`, async t => {
    const { project, cache } = fixture(t);
    const workspace = new ShadowWorkspace(project, cache);
    const store = new DiagnosticsStore(project);
    const scans: Array<(output: ReturnType<typeof report>) => void> = [];
    const engine = new OxlintEngine(workspace, store, {
      binaryPath: 'controlled-oxlint',
      run: () => new Promise(resolve => scans.push(resolve)),
    });
    engine.start();
    t.after(() => engine.stop());

    store.replaceSourceDiagnostics('oxlint', parseOxlintJsonOutput(report(oldFull).stdout, project));
    const full = engine.lintFiles();
    const file = engine.lintFiles([path.join(project, 'entry.ts')]);
    assert.equal(scans.length, 2);
    scans[1](report(newFile));
    assert.equal((await file).lintFailure, undefined);
    assert.deepEqual(store.query({ files: ['entry.ts'] }).map(item => item.file), newFile);
    scans[0](report(oldFull));
    assert.equal((await full).lintFailure, undefined);
    assert.deepEqual(store.query().map(item => item.file), expected);
    assert.equal(engine.getState().status, 'ready');
  });
}

test('frontend plugin recommends a detected project, switches real IPC diagnostics and isolates cache', async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-frontend-home-'));
  t.mock.method(os, 'homedir', () => home);
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const { project, cache } = fixture(t);
  const execGit = (...args: string[]) => execFileSync('git', ['-C', project, ...args], { encoding: 'utf8' });
  fs.writeFileSync(path.join(project, 'package.json'), '{"name":"qa-frontend","private":true}');
  fs.writeFileSync(path.join(project, 'entry.ts'), 'debugger;\n');
  fs.writeFileSync(path.join(project, '.oxlintrc.json'), '{"rules":{"no-debugger":"error"}}');
  execGit('init', '-q');
  execGit('add', '.');
  execGit('-c', 'user.name=QA', '-c', 'user.email=qa@example.invalid', 'commit', '-qm', 'fixture');

  const daemon = new ShadowToolchainDaemon({ projectRoot: project, cacheBaseDir: cache, enableTypecheck: false });
  try {
    await daemon.start();
    const ipc = new IpcClient(daemon.workspace.paths.socketPath);
    type Reply<T> = { ok: true; result: T } | { ok: false; message: string };
    async function plugin<T>(command: string, fields: Record<string, unknown> = {}) {
      const reply = await ipc.call<Reply<T>>('plugin_command', { command: 'plugin_' + command, id: 'frontend-diagnostics', ...fields });
      assert.ok(reply.ok, !reply.ok ? reply.message : undefined);
      return reply.result;
    }
    const entry = (await plugin<PluginListItem[]>('list')).find(item => item.manifest.id === 'frontend-diagnostics');
    assert.equal(entry?.category, 'dev-diagnostics');
    assert.equal(entry?.recommended, true);
    assert.equal(entry?.enabled, true);
    const lintAndCheck = async () => {
      assert.equal((await ipc.triggerLint({ files: ['entry.ts'] })).lintFailure, undefined);
      const result = await ipc.getDiagnostics({ files: ['entry.ts'], sources: ['oxlint'], fresh: true });
      assert.equal(result.lintFailure, undefined);
      assert.equal(result.diagnostics.length, 1);
      assert.match(result.diagnostics[0].code, /no-debugger/);
    };

    await lintAndCheck();
    assert.equal((await ipc.triggerLint({})).lintFailure, undefined);
    const doctor = await plugin<{ checks: { key: string; status: string }[] }>('doctor');
    assert.ok(doctor.checks.some(check => check.key === 'lint' && check.status === 'pass'));
    const running = (await plugin<PluginStatusResult>('status')).plugins.find(item => item.id === 'frontend-diagnostics');
    assert.equal(running?.cachePath, path.join(daemon.workspace.paths.rootDir, 'plugins', 'frontend-diagnostics'));
    assert.equal(fs.existsSync(path.join(running.cachePath, '.oxlintrc.json')), false);

    await plugin('disable');
    assert.equal((await ipc.health()).engines.lint.status, 'disabled');
    assert.ok((await ipc.triggerLint({ files: ['entry.ts'] })).lintFailure);
    const disabled = await ipc.getDiagnostics({ files: ['entry.ts'], fresh: true });
    assert.ok(disabled.lintFailure);
    assert.equal(disabled.diagnostics.length, 0);
    await plugin('cache_clear');
    assert.equal(fs.existsSync(path.join(running.cachePath, '.oxlintrc.json')), false);

    await plugin('enable');
    await plugin('config_set', { key: 'lintEnabled', value: false });
    assert.equal((await ipc.health()).engines.lint.status, 'disabled');
    await plugin('config_set', { key: 'lintEnabled', value: true });
    await plugin('recover');
    await lintAndCheck();
    const logs = await plugin<{ message: string }[]>('logs');
    assert.ok(logs.some(entry => entry.message === 'Plugin disabled.'));
    assert.ok(logs.some(entry => entry.message === 'Plugin circuit reset.'));
    assert.equal(execGit('status', '--porcelain', '--untracked-files=all', '--ignored'), '');
  } finally {
    await daemon.stop();
  }
});

test('non-frontend repositories are not recommended and do not start diagnostic engines', async t => {
  const { project, cache } = fixture(t);
  fs.writeFileSync(path.join(project, 'Cargo.toml'), '[workspace]\n');
  fs.mkdirSync(path.join(project, 'node_modules'));
  fs.writeFileSync(path.join(project, 'node_modules', 'package.json'), '{}');
  const daemon = new ShadowToolchainDaemon({ projectRoot: project, cacheBaseDir: cache });
  try {
    await daemon.start();
    const ipc = new IpcClient(daemon.workspace.paths.socketPath);
    const reply = await ipc.call<{ ok: boolean; result: PluginListItem[] }>('plugin_command', { command: 'plugin_list' });
    assert.ok(reply.ok);
    const entry = reply.result.find(item => item.manifest.id === 'frontend-diagnostics');
    assert.deepEqual([entry?.enabled, entry?.recommended, entry?.matchedStacks], [false, false, []]);
    assert.deepEqual(Object.values((await ipc.health()).engines).map(engine => engine.status), ['disabled', 'disabled']);
  } finally {
    await daemon.stop();
  }
});

test('failed foreground lint trips the diagnostics circuit while the daemon stays available', async t => {
  const { project, cache } = fixture(t);
  fs.writeFileSync(path.join(project, 'entry.ts'), 'export const x = 1;');
  const daemon = new ShadowToolchainDaemon({
    projectRoot: project, cacheBaseDir: cache, oxlintBinary: path.join(project, 'missing-oxlint'),
    enableTypecheck: false, enableWatcher: false,
  });
  await daemon.start();
  try {
    const ipc = new IpcClient(daemon.workspace.paths.socketPath);
    for (let attempt = 0; attempt < 3; attempt++) {
      assert.ok((await ipc.triggerLint({ files: ['entry.ts'] })).lintFailure);
    }
    const status = await ipc.call<{ result: PluginStatusResult }>('plugin_command', { command: 'plugin_status' });
    assert.equal(status.result.plugins.find(plugin => plugin.id === 'frontend-diagnostics')?.status, 'circuit_open');
    assert.match((await ipc.health()).engines.lint.detail ?? '', /circuit is open/i);
  } finally {
    await daemon.stop();
  }
});

for (const name of ['.oxlintrc.jsonc', '.oxlintrc.json']) {
  test(`#186 #187 ${name} applies host-relative overrides with JSON taking priority`, async t => {
    const { project, cache } = fixture(t);
    fs.mkdirSync(path.join(project, 'src/pages'), { recursive: true });
    for (const file of ['src/pages/view.ts', 'src/other.ts']) fs.writeFileSync(path.join(project, file), 'debugger;');
    fs.writeFileSync(path.join(project, '.oxlintrc.jsonc'), '{"rules":{"no-debugger":"off"}}');
    const config = `{
      // only page components
      "rules": {"no-debugger":"off"},
      "overrides": [{"files":["src/pages/**"],"rules":{"no-debugger":"error"}}]
    }`;
    fs.writeFileSync(path.join(project, name), config);
    const daemon = new ShadowToolchainDaemon({ projectRoot: project, cacheBaseDir: cache, enableTypecheck: false });
    try {
      await daemon.start();
      const ipc = new IpcClient(daemon.workspace.paths.socketPath);
      const result = await ipc.getDiagnostics({ fresh: true, sources: ['oxlint'] });
      assert.equal(result.lintFailure, undefined);
      assert.deepEqual(result.diagnostics.map(d => [d.file, d.severity]), [['src/pages/view.ts', 'error']]);
      assert.equal(fs.readFileSync(path.join(project, name), 'utf8'), config);
      fs.writeFileSync(path.join(project, '.oxlintrc.json'), '{"rules":{"no-debugger":"off"}}');
      const updated = await ipc.getDiagnostics({ fresh: true, sources: ['oxlint'] });
      assert.equal(updated.lintFailure, undefined);
      assert.deepEqual(updated.diagnostics, []);
    } finally {
      await daemon.stop();
    }
  });
}

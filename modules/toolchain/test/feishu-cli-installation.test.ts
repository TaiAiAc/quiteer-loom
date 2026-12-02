import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { CLI_VERSION } from '../../plugins/feishu-tables/src/install-lark-cli.mjs';

const plugin = fileURLToPath(new URL('../../plugins/feishu-tables/src/cli.mjs', import.meta.url));
const windows = process.platform === 'win32';
const executable = windows ? 'lark-cli.exe' : 'lark-cli';

function write(file: string, contents: string) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, contents);
}

function fixture(t: TestContext) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'quiteer cli test-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const bin = path.join(home, 'bin');
  fs.mkdirSync(bin);
  const config = path.join(home, '.config', 'quiteer-loom');
  const managed = path.join(config, 'tools', 'lark-cli', CLI_VERSION, executable);
  const env: NodeJS.ProcessEnv = {
    HOME: home, USERPROFILE: home, APPDATA: path.join(home, 'roaming'), LOCALAPPDATA: path.join(home, 'local'),
    PATH: bin, SystemRoot: process.env.SystemRoot, TEMP: home, TMP: home, TMPDIR: home,
    npm_config_cache: path.join(home, 'npm-cache'), npm_config_offline: 'true',
  };
  function run(...args: string[]) {
    const result = spawnSync(process.execPath, [plugin, ...args], { cwd: home, env, encoding: 'utf8', windowsHide: true, timeout: 20_000 });
    if (result.error) throw result.error;
    return result;
  }
  function ok(...args: string[]) {
    const result = run(...args);
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  }
  return { home, bin, config, managed, env, run, ok };
}

// A native executable fixture lets Windows exercise the same execFile path as the desktop.
function placeCompatibleCli(directory: string) {
  fs.mkdirSync(directory, { recursive: true });
  const file = path.join(directory, executable);
  const version = 'lark-cli version 1.0.100';
  if (windows) {
    const source = path.join(directory, 'fixture.cs');
    write(source, `class Fixture { static void Main(string[] args) { System.Console.WriteLine(args[0] == "--version" ? "${version}" : "{}"); } }`);
    const compiler = path.join(process.env.SystemRoot!, 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe');
    execFileSync(compiler, ['/nologo', '/target:exe', '/out:' + file, source], { windowsHide: true });
  } else {
    write(file, `#!/bin/sh\nif [ "$1" = "--version" ]; then echo '${version}'; else echo '{}'; fi\n`);
    fs.chmodSync(file, 0o755);
  }
  return file;
}

test('CLI uninstall requires confirmation, removes a damaged managed binary and preserves user data', t => {
  const { home, config, managed, run, ok } = fixture(t);
  write(managed, 'damaged download');
  const keep = [
    path.join(path.dirname(managed), 'user-file'),
    path.join(config, 'secrets', 'feishu-session.json'),
    path.join(config, 'lark-cli', 'config.json'),
    path.join(home, '.cache', 'shadow-toolchain', 'project', 'tasks', 'SPRINT', 'index.json'),
  ];
  for (const file of keep) write(file, '{}');
  assert.deepEqual(ok('auth-status').cliInstallation, { source: 'managed', executable: managed });
  assert.match(run('uninstall').stderr, /需要确认/);
  assert.match(run('uninstall', '--yes', '--expected-cli').stderr, /路径/);
  assert.match(run('uninstall', '--yes', '--expected-cli', managed + '.old').stderr, /位置已变化/);
  assert.ok(fs.existsSync(managed));
  assert.deepEqual(ok('uninstall', '--yes', '--expected-cli', managed), { removed: true, source: 'managed' });
  assert.equal(fs.existsSync(managed), false);
  for (const file of keep) assert.equal(fs.readFileSync(file, 'utf8'), '{}');
  // A developer workstation can have a second, system-wide copy in /usr/local/bin.
  if (ok('auth-status').cliInstallation) {
    assert.match(run('uninstall', '--yes', '--expected-cli', managed).stderr, /位置已变化/);
  } else {
    assert.deepEqual(ok('uninstall', '--yes', '--expected-cli', managed), { removed: false });
  }
});

test('removing a managed copy exposes the external CLI and protects redirected directories', t => {
  const { bin, config, managed, run, ok } = fixture(t);
  const other = placeCompatibleCli(bin);
  write(managed, 'damaged download');
  assert.equal(ok('uninstall', '--yes', '--expected-cli', managed).removed, true);
  assert.equal(fs.existsSync(path.dirname(managed)), false);
  assert.deepEqual(ok('auth-status').cliInstallation, { source: 'external', executable: other });
  assert.match(run('uninstall', '--yes', '--expected-cli', managed).stderr, /位置已变化/);
  assert.match(run('uninstall', '--yes', '--expected-cli', other).stderr, /原安装工具/);
  const tool = path.join(config, 'tools', 'lark-cli');
  fs.mkdirSync(tool, { recursive: true });
  fs.symlinkSync(bin, path.dirname(managed), windows ? 'junction' : 'dir');
  assert.equal(ok('auth-status').cliInstallation.source, 'external');
  assert.match(run('uninstall', '--yes', '--expected-cli', managed).stderr, /原安装工具|位置已变化/);
  assert.ok(fs.existsSync(other));
});

test('global uninstall uses the owning npm prefix and never removes a different installation', t => {
  const { home, env, run, ok } = fixture(t);
  const prefix = path.join(home, 'global');
  const prefixBin = windows ? prefix : path.join(prefix, 'bin');
  const modules = windows ? path.join(prefix, 'node_modules') : path.join(prefix, 'lib', 'node_modules');
  const installed = path.join(modules, '@larksuite', 'cli', 'bin', executable);
  const npm = [process.env.npm_execpath, path.join(path.dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js'),
    path.resolve(path.dirname(process.execPath), '../lib/node_modules/npm/bin/npm-cli.js'), '/usr/share/nodejs/npm/bin/npm-cli.js']
    .find(candidate => candidate && fs.existsSync(candidate));
  assert.ok(npm, 'This package-manager integration test requires npm.');
  const pkg = path.join(home, 'fixture-package');
  write(path.join(pkg, 'package.json'), JSON.stringify({ name: '@larksuite/cli', version: '1.0.100', bin: { 'lark-cli': 'scripts/run.js' } }));
  write(path.join(pkg, 'scripts', 'run.js'), '#!/usr/bin/env node\n');
  placeCompatibleCli(path.join(pkg, 'bin'));
  const npmOptions = { cwd: home, env, windowsHide: true, encoding: 'utf8' as const };
  const tarball = JSON.parse(execFileSync(process.execPath, [npm, 'pack', pkg, '--json', '--ignore-scripts'], npmOptions))[0].filename;
  execFileSync(process.execPath, [npm, 'install', '--global', '--prefix', prefix, '--ignore-scripts', '--no-audit', '--no-fund', path.join(home, tarball)], npmOptions);
  const wrongPrefix = path.join(home, 'other-global');
  const otherModules = windows ? path.join(wrongPrefix, 'node_modules') : path.join(wrongPrefix, 'lib', 'node_modules');
  const keep = path.join(otherModules, '@larksuite', 'cli', 'package.json');
  write(keep, '{}');
  const log = path.join(home, 'npm-calls');
  function npmLauncher(dir: string, ownPrefix: string) {
    const script = path.join(dir, 'node_modules', 'npm', 'bin', 'npm-cli.js');
    write(script, `process.env.npm_config_prefix = ${JSON.stringify(ownPrefix)};
      require('node:fs').appendFileSync(${JSON.stringify(log)}, JSON.stringify([process.env.npm_config_prefix, ...process.argv.slice(2)]) + '\\n');
      require(${JSON.stringify(npm)});`);
    const node = path.join(dir, windows ? 'node.exe' : 'node');
    fs.copyFileSync(process.execPath, node);
    if (!windows) fs.symlinkSync(script, path.join(dir, 'npm'));
  }
  const wrongBin = path.join(home, 'default-node');
  const ownerBin = path.join(home, 'owning-node');
  npmLauncher(wrongBin, wrongPrefix);
  env.PATH = [wrongBin, prefixBin].join(path.delimiter);
  assert.equal(ok('auth-status').cliInstallation.source, 'external');
  assert.match(run('uninstall', '--yes', '--expected-cli', installed).stderr, /原安装工具/);
  npmLauncher(ownerBin, prefix);
  env.PATH += path.delimiter + ownerBin;
  assert.deepEqual(ok('auth-status').cliInstallation, { source: 'npm', executable: installed });
  assert.deepEqual(ok('uninstall', '--yes', '--expected-cli', installed), { removed: true, source: 'npm' });
  assert.equal(fs.existsSync(installed), false);
  assert.equal(fs.existsSync(path.join(prefixBin, windows ? 'lark-cli.cmd' : 'lark-cli')), false);
  assert.equal(fs.readFileSync(keep, 'utf8'), '{}');
  const calls: string[][] = fs.readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  const removals = calls.filter(call => call[1] === 'uninstall');
  assert.equal(removals.length, 1);
  assert.equal(removals[0][0], prefix);
  assert.equal(removals[0][removals[0].indexOf('--prefix') + 1], prefix);
});

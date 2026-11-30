/**
 * Linux acceptance fixture (Node built-ins only, nothing installed into projects).
 *   node repro-diagnostic-credibility.mjs REPO SHADOW_CHECK TSC VUE_TSC baseline|fixed [--handlers-only]
 * Build TypeScript and the Rust CLI at the corresponding REPO checkout first.
 * --handlers-only isolates the exact same daemon handlers from a blocked socket.
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, writeFile, rm, utimes, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const [repo, cli, tsc, vueTsc, stage, mode] = process.argv.slice(2);
assert.ok(repo && cli && tsc && vueTsc && ['baseline', 'fixed'].includes(stage),
  'Usage: node repro-diagnostic-credibility.mjs REPO SHADOW_CHECK TSC VUE_TSC baseline|fixed [--handlers-only]');
const handlersOnly = mode === '--handlers-only';
const dist = (...parts) => pathToFileURL(path.resolve(repo, 'modules/toolchain/dist', ...parts));
const { ShadowToolchainDaemon } = await import(dist('daemon/daemon.js'));
const { IpcServer } = await import(dist('ipc/server.js'));
const { IpcClient } = await import(dist('ipc/client.js'));

const temp = await mkdtemp(path.join(tmpdir(), 'loom-diag-'));
const registries = new WeakMap();
if (handlersOnly) {
  const originalRegister = IpcServer.prototype.register;
  IpcServer.prototype.register = function (key, handler) {
    const handlers = registries.get(this) ?? new Map();
    handlers.set(key, handler);
    registries.set(this, handlers);
    return originalRegister.call(this, key, handler);
  };
  IpcServer.prototype.start = async function () {};
}
const emit = (name, data) => console.log(JSON.stringify({ name, stage, transport: handlersOnly ? 'handlers-only' : 'native', ...data }));
const depPath = path.resolve(tsc);
const vuePath = path.resolve(vueTsc);
const code = 'packages/shared/value.ts';
const writeValue = (root, broken) => writeFile(path.join(root, code),
  `export const n: number = ${broken ? '"oops"' : '1'};\n`);
async function waitUntil(predicate, ms = 10_000) {
  const end = Date.now() + ms;
  while (!predicate()) {
    if (Date.now() >= end) throw new Error('Fixture timed out waiting for checker');
    await sleep(20);
  }
}
async function withDaemon(root, vueTscBinary, body) {
  const cache = path.join(temp, 'cache');
  const daemon = new ShadowToolchainDaemon({
    projectRoot: root, cacheBaseDir: cache, enableLint: false, enableWatcher: false,
    ts7Binary: depPath, vueTscBinary,
  });
  try {
    await daemon.start();
    const client = new IpcClient(daemon.workspace.paths.socketPath, { timeoutMs: 20_000 });
    const direct = (method, params) => registries.get(daemon.ipcServer).get(method)(params);
    const health = () => handlersOnly ? direct('health') : client.health();
    const call = (args) => new Promise((resolve, reject) => {
      const start = performance.now();
      const child = spawn(path.resolve(cli), [...args, '--project', root, '--cache-dir', cache],
        { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
      const timer = setTimeout(() => child.kill(), 25_000);
      let stdout = '', stderr = '';
      child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
      child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
      child.on('error', reject);
      child.on('close', (exit, signal) => {
        clearTimeout(timer);
        if (signal) return reject(new Error(`shadow-check ended on ${signal}`));
        resolve({ stdout: stdout.trim(), stderr: stderr.trim(), exit, ms: performance.now() - start });
      });
    });
    const fresh = async (file, strict = false, freshTimeoutMs) => {
      if (handlersOnly) {
        const start = performance.now();
        const result = await direct('get_diagnostics', { files: [file], fresh: true, freshTimeoutMs });
        return { result, ms: performance.now() - start };
      }
      const line = await call([file, '--fresh', '--json', ...(strict ? ['--strict'] : [])]);
      return { ...line, result: line.stdout ? JSON.parse(line.stdout).result : undefined };
    };
    await body({ daemon, client, health, fresh, call });
  } finally {
    await daemon.stop();
  }
}
let benchmarkPassed = true;
try {
  const mono = path.join(temp, 'mono');
  const web = path.join(mono, 'apps/web');
  await mkdir(web, { recursive: true });
  await mkdir(path.join(mono, 'packages/shared'), { recursive: true });
  await writeFile(path.join(mono, 'tsconfig.json'), '{"files":[],"references":[{"path":"./apps/web"}]}\n');
  await writeFile(path.join(web, 'tsconfig.json'),
    '{"compilerOptions":{"strict":true,"types":[],"skipLibCheck":true},"include":["index.ts"]}\n');
  await writeFile(path.join(web, 'index.ts'),
    'import { n } from "../../packages/shared/value"; export const web = n;\n');
  await writeValue(mono, false);
  await withDaemon(mono, vuePath, async ({ daemon, client, fresh }) => {
    await waitUntil(() => /diagnostics$/.test(daemon.getHealth().engines.typecheck.detail ?? ''));
    await writeValue(mono, true);
    const typo = await fresh(code);
    emit('monorepo_typo', typo);
    const compiler = spawnSync(vuePath, ['--noEmit', '--pretty', 'false', '-p', 'apps/web/tsconfig.json'],
      { cwd: mono, encoding: 'utf8' });
    emit('compiler_control', { stdout: compiler.stdout.trim(), stderr: compiler.stderr.trim(), exit: compiler.status });
    assert.equal(compiler.status, 2);
    assert.match(compiler.stdout, /TS2322/);
    if (stage === 'baseline') return;
    assert.equal(typo.result?.typecheckFreshness?.status, 'complete');
    assert.ok(typo.result?.diagnostics.some((d) => d.code === 'TS2322'));
    if (!handlersOnly) assert.equal(typo.exit, 2);
    await writeValue(mono, false);
    const repaired = await fresh(code, true);
    emit('monorepo_repaired', repaired);
    assert.equal(repaired.result?.typecheckFreshness?.status, 'complete');
    assert.equal(repaired.result?.summary.errorCount, 0);
    if (!handlersOnly) assert.equal(repaired.exit, 0);
    const outside = 'packages/shared/not-imported.ts';
    await writeFile(path.join(mono, outside), 'export const n: number = "excluded";\n');
    const uncovered = await fresh(outside, true, 60);
    emit('not_covered', uncovered);
    assert.equal(uncovered.result?.typecheckFreshness?.status, 'not_covered');
    if (!handlersOnly) assert.equal(uncovered.exit, 1);
    const samples = [];
    for (let i = 0; i < 80; ++i) {
      const broken = i % 2 === 0;
      const start = performance.now();
      await writeValue(mono, broken);
      const { result, exit } = await fresh(code, true);
      const codePresent = result?.diagnostics.some((d) => d.code === 'TS2322');
      samples.push({ ms: +(performance.now() - start).toFixed(3), broken,
        correct: result?.typecheckFreshness?.status === 'complete' && codePresent === broken &&
          (handlersOnly || exit === (broken ? 2 : 0)), exit, status: result?.typecheckFreshness?.status });
    }
    const timings = samples.map((x) => x.ms).sort((a, b) => a - b);
    const quantile = (q) => timings[Math.ceil(q * timings.length) - 1];
    const correct = samples.filter((x) => x.correct).length;
    emit('benchmark', { n: samples.length, correct, p50Ms: quantile(.5), p95Ms: quantile(.95), samples });
    const now = new Date();
    const future = new Date(now.getTime() + 2000);
    await utimes(path.join(mono, code), future, future);
    const timedOut = handlersOnly ? (await fresh(code, true, 50)).result :
      await client.getDiagnostics({ files: [code], fresh: true, freshTimeoutMs: 50 });
    emit('timeout_ipc', { result: timedOut });
    assert.equal(timedOut.typecheckFreshness?.status, 'timeout');
    benchmarkPassed = correct === samples.length;
    assert.deepEqual((await readdir(web)).sort(), ['index.ts', 'tsconfig.json']);
  });
  const exiting = path.join(temp, 'exit');
  await mkdir(exiting);
  await writeFile(path.join(exiting, 'tsconfig.json'), '{"files":["index.ts"],"compilerOptions":{"types":[]}}');
  await writeFile(path.join(exiting, 'index.ts'), 'export const n = 1;\n');
  const marker = path.join(temp, 'watch-exited');
  const controlledWatcher = path.join(temp, 'vue-tsc-exits');
  await writeFile(controlledWatcher, `#!${process.execPath}
console.log('Starting compilation in watch mode...');
setTimeout(() => { require('node:fs').writeFileSync(${JSON.stringify(marker)}, '37'); process.exit(37); }, 40);
`, { mode: 0o700 });
  await withDaemon(exiting, controlledWatcher, async ({ health, fresh, call }) => {
    await waitUntil(() => existsSync(marker));
    await sleep(60);
    const state = await health();
    emit('checker_exit_health', { state, ...(handlersOnly ? {} : { cli: await call(['status', '--json']) }) });
    const normal = await fresh('index.ts', false, 150);
    const strict = await fresh('index.ts', true, 150);
    emit('checker_exit_normal', normal);
    emit('checker_exit_strict', strict);
    if (stage !== 'fixed') return;
    assert.equal(state.engines.typecheck.status, 'error');
    assert.match(state.engines.typecheck.detail, /code 37/);
    assert.equal(normal.result?.typecheckFreshness?.status, 'checker_exited');
    assert.equal(strict.result?.typecheckFreshness?.status, 'checker_exited');
    if (!handlersOnly) {
      assert.equal(normal.exit, 0);
      assert.equal(strict.exit, 1);
      assert.match(strict.stderr, /checker_exited/);
    }
  });
  assert.ok(benchmarkPassed, 'One or more immediate post-save checks did not verify the expected result');
} finally {
  await rm(temp, { recursive: true, force: true });
}

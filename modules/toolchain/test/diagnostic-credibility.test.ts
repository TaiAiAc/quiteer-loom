import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { resolveSolutionTypecheckConfig } from '../../plugins/frontend-diagnostics/src/tsconfig-generator.js';
import { DiagnosticsStore } from '../src/diagnostics/store.js';
import { TscWatchStreamParser, TypecheckEngine } from '../../plugins/frontend-diagnostics/src/typecheck-engine.js';
import { ShadowWorkspace } from '../src/workspace/shadow-workspace.js';

test('only follows an unambiguous solution reference, preserving multi-project config', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-config-ref-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const config = path.join(root, 'tsconfig.json');
  const child = path.join(root, 'apps', 'web', 'tsconfig.json');
  fs.mkdirSync(path.dirname(child), { recursive: true });
  fs.writeFileSync(child, '{"include":["index.ts"]}');
  fs.writeFileSync(config, '{"files":[],"references":[{"path":"./apps/web"}]}');
  assert.equal(resolveSolutionTypecheckConfig(root, config), child);
  fs.writeFileSync(config, '{"files":[],"references":[{"path":"./apps/web"},{"path":"./apps/api"}]}');
  assert.equal(resolveSolutionTypecheckConfig(root, config), config);
});

test('tracks file coverage per watch cycle, including imported files and split chunks', () => {
  const root = path.resolve(os.tmpdir(), 'loom-parser-fixture');
  const imported = path.join(root, 'packages', 'shared', 'value.ts');
  const parser = new TscWatchStreamParser(root, 'vue-tsc');
  assert.deepEqual(parser.feed('Starting compilation in watch mode...\n' + imported.slice(0, 8)), []);
  assert.equal(parser.compiling, true);
  const [first] = parser.feed(imported.slice(8) + '\nFound 0 errors. Watching for file changes.\n');
  assert.equal(parser.compiling, false);
  assert.deepEqual([...first.programFiles], [process.platform === 'win32' ? imported.toLowerCase() : imported]);
  const [next] = parser.feed(
    'File change detected. Starting incremental compilation...\nFound 0 errors. Watching for file changes.\n',
  );
  assert.equal(next.programFiles.size, 0);
  assert.equal(first.programFiles.size, 1);
});

test('a fallback checker exiting before the first batch updates health and releases a pending wait',
  { skip: process.platform === 'win32' }, async (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-checker-exit-'));
    const project = path.join(root, 'project');
    fs.mkdirSync(project);
    fs.writeFileSync(path.join(project, 'index.ts'), 'export const n = 1;\n');
    const watcher = path.join(root, 'vue-tsc');
    fs.writeFileSync(watcher,
      `#!${process.execPath}\nconsole.log('Starting compilation in watch mode...'); setTimeout(() => process.exit(37), 30);\n`,
      { mode: 0o700 });
    const workspace = new ShadowWorkspace(project, path.join(root, 'cache'));
    workspace.ensureInitialized();
    const engine = new TypecheckEngine(workspace, new DiagnosticsStore(project), {
      ts7Binary: path.join(root, 'missing-ts7'),
      vueTscBinary: watcher,
    });
    t.after(() => {
      engine.stop();
      fs.rmSync(root, { recursive: true, force: true });
    });
    engine.start();
    const result = await engine.getFreshness(['index.ts'], 2_000);
    assert.equal(result.status, 'checker_exited');
    assert.equal(engine.getState().active, false);
    assert.equal(engine.getState().status, 'error');
    assert.match(engine.getState().detail ?? '', /with code 37/);
    assert.deepEqual(await engine.getFreshness(['index.ts']), result);
  });

test('fresh coverage separates an excluded file and a timeout on a known source',
  { skip: process.platform === 'win32' }, async (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-checker-coverage-'));
    const project = path.join(root, 'project');
    fs.mkdirSync(project);
    const covered = path.join(project, 'covered.ts');
    const dependency = path.join(root, 'external.ts');
    fs.writeFileSync(dependency, 'export const value = 1;');
    fs.writeFileSync(covered, 'export const n = 1;\n');
    fs.writeFileSync(path.join(project, 'excluded.ts'), 'export const n = 1;\n');
    const watcher = path.join(root, 'checker');
    fs.writeFileSync(watcher, `#!${process.execPath}
console.log('Starting compilation in watch mode...');
console.log(${JSON.stringify(covered)});
console.log(${JSON.stringify(dependency)});
console.log('Found 0 errors. Watching for file changes.');
setInterval(() => {}, 1000);
`, { mode: 0o700 });
    const workspace = new ShadowWorkspace(project, path.join(root, 'cache'));
    workspace.ensureInitialized();
    const engine = new TypecheckEngine(workspace, new DiagnosticsStore(project), { ts7Binary: watcher });
    t.after(() => {
      engine.stop();
      fs.rmSync(root, { recursive: true, force: true });
    });
    engine.start();
    assert.ok(!engine.getState().hasVerifiedResult);
    assert.equal((await engine.getFreshness(['covered.ts'], 2_000)).status, 'complete');
    assert.equal(engine.getState().hasVerifiedResult, true);
    assert.deepEqual(await engine.getFreshness(['excluded.ts'], 20), {
      status: 'not_covered',
      diagnosticsCurrent: true,
      detail: 'Requested files were not in the last completed TypeScript program',
      files: ['excluded.ts'],
    });
    const future = new Date(Date.now() + 2000);
    fs.utimesSync(dependency, future, future);
    assert.equal((await engine.getFreshness(['covered.ts'], 25)).status, 'timeout');
    fs.unlinkSync(dependency);
    assert.equal((await engine.getFreshness(['covered.ts'], 25)).status, 'timeout');
    assert.equal((await engine.getFreshness(['README.md'])).status, 'not_applicable');
  });

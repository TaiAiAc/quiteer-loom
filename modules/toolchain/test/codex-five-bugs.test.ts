import { parsePorcelainV1Z } from '../src/tools/git-porcelain.js';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createGitSafetySnapshot } from '../../../plugins/git-safety/src/snapshot.js';
import { generateRepoMap } from '../src/tools/repo-map.js';
import { analyzeFileImpact } from '../src/tools/file-impact.js';
import {
  acquireFileLocks,
  releaseFileLocksDetailed,
  scanBranchFileOverlaps,
} from '../../../plugins/git-safety/src/file-locks.js';
import {
  addWorkspaceTodo,
  deleteWorkspaceTodo,
  editWorkspaceTodo,
  listWorkspaceTodos,
  updateWorkspaceTodoStatus,
} from '../src/tools/todos.js';
import { ShadowWorkspace } from '../src/workspace/shadow-workspace.js';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('Bug 1: deleted todo IDs are never recycled and stale IDs cannot complete new tasks', () => {
  const proj = makeTempDir('loom-todo-proj-');
  const cache = makeTempDir('loom-todo-cache-');
  const ws = new ShadowWorkspace(proj, cache);

  const oldTask = addWorkspaceTodo(ws, { title: '旧任务' });
  assert.equal(oldTask.id, 'T-01');

  deleteWorkspaceTodo(ws, 'T-01');

  const newTask = addWorkspaceTodo(ws, { title: '新任务' });
  assert.equal(newTask.id, 'T-02');

  assert.throws(
    () => updateWorkspaceTodoStatus(ws, 'T-01', 'done'),
    /not found|already deleted/i,
  );

  const remaining = listWorkspaceTodos(ws, 'all');
  assert.equal(remaining.length, 1);
  assert.equal(remaining[0].id, 'T-02');
  assert.equal(remaining[0].status, 'pending');
});

test('create receipts are project-local and survive edits, deletion and store reopen', t => {
  const root = makeTempDir('loom-create-retry-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const open = (name: string) => new ShadowWorkspace(path.join(root, name), path.join(root, 'cache'));
  const input = { creationKey: '12'.repeat(16), title: 'same', note: 'original' };
  const ws = open('A');
  const first = addWorkspaceTodo(ws, input);
  assert.equal(addWorkspaceTodo(open('A'), input).id, first.id);
  assert.throws(() => addWorkspaceTodo(ws, { ...input, note: 'new' }), /打开该记录编辑/);
  updateWorkspaceTodoStatus(ws, first.id, 'done');
  assert.equal(addWorkspaceTodo(ws, input).status, 'done');
  assert.equal(addWorkspaceTodo(open('B'), input).id, 'T-01');
  deleteWorkspaceTodo(ws, first.id);
  assert.throws(() => addWorkspaceTodo(open('A'), input), /已被删除/);
  assert.equal(addWorkspaceTodo(ws, { ...input, creationKey: '34'.repeat(16) }).id, 'T-02');
  assert.equal(listWorkspaceTodos(ws).length, 1);
});

test('todo edits reject stale revisions, including legacy records and external status changes', t => {
  const root = makeTempDir('loom-todo-revision-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const host = path.join(root, 'host');
  fs.mkdirSync(host);
  const ws = new ShadowWorkspace(host, path.join(root, 'cache'));
  ws.ensureInitialized();
  const id = 'T-01';
  const legacy = { id, title: 'original', priority: 'normal', status: 'pending', createdAt: '2025-01-01' };
  fs.writeFileSync(path.join(ws.paths.rootDir, 'todos.json'), JSON.stringify([legacy]));
  assert.equal(listWorkspaceTodos(ws)[0].revision, 0);
  assert.equal(editWorkspaceTodo(ws, { id, title: 'first', expectedRevision: 0 }).revision, 1);
  assert.throws(() => editWorkspaceTodo(ws, { id, title: 'stale', expectedRevision: 0 }), /已被其他操作更新/);
  updateWorkspaceTodoStatus(ws, id, 'done');
  assert.throws(() => editWorkspaceTodo(ws, { id, status: 'pending', expectedRevision: 1 }), /已被其他操作更新/);
  const [saved] = listWorkspaceTodos(ws);
  assert.deepEqual([saved.title, saved.status, saved.revision], ['first', 'done', 2]);
  deleteWorkspaceTodo(ws, id);
  assert.throws(() => editWorkspaceTodo(ws, { id, title: 'gone', expectedRevision: 2 }), /already deleted/);
  assert.deepEqual(listWorkspaceTodos(ws), []);
});

test('Bug 2: worktree overlap radar preserves leading porcelain space across staged & unstaged worktrees', async () => {
  assert.deepEqual(parsePorcelainV1Z(' M alpha.ts\0'), ['alpha.ts']);
  assert.deepEqual(parsePorcelainV1Z('M  alpha.ts\0'), ['alpha.ts']);

  const root = makeTempDir('loom-wt-main-');
  const wt2 = makeTempDir('loom-wt-feat-');
  fs.rmSync(wt2, { recursive: true, force: true });

  const git = (cwd: string, args: string[]) =>
    execFileSync('git', args, { cwd, stdio: 'pipe', encoding: 'utf8' });

  git(root, ['init', '-b', 'main']);
  git(root, ['config', 'user.email', 'qa@quiteer.dev']);
  git(root, ['config', 'user.name', 'Quiteer QA']);
  fs.writeFileSync(path.join(root, 'alpha.ts'), 'export const a = 1;\n', 'utf8');
  git(root, ['add', 'alpha.ts']);
  git(root, ['commit', '-m', 'init']);

  git(root, ['worktree', 'add', '-b', 'feat-b', wt2]);

  // Main worktree: staged edit (M  alpha.ts)
  fs.writeFileSync(path.join(root, 'alpha.ts'), 'export const a = 2;\n', 'utf8');
  git(root, ['add', 'alpha.ts']);

  // Second worktree: unstaged edit ( M alpha.ts)
  fs.writeFileSync(path.join(wt2, 'alpha.ts'), 'export const a = 3;\n', 'utf8');

  const report = await scanBranchFileOverlaps(root, parsePorcelainV1Z);
  assert.equal(report.overlappingFiles.length, 1);
  assert.equal(report.overlappingFiles[0].file, 'alpha.ts');
  assert.deepEqual(report.overlappingFiles[0].branches, ['feat-b', 'main']);
  for (const wt of [root, wt2]) fs.mkdirSync(path.join(wt, 'new'));
  fs.writeFileSync(path.join(root, 'new', 'job.ts'), 'main');
  fs.writeFileSync(path.join(wt2, 'new', 'job.ts'), 'branch');
  git(root, ['add', 'new/job.ts']);
  assert.ok((await scanBranchFileOverlaps(root, parsePorcelainV1Z)).overlappingFiles.some(row => row.file === 'new/job.ts'));
  fs.renameSync(path.join(wt2, 'new', 'job.ts'), path.join(wt2, 'new', 'other.ts'));
  assert.deepEqual((await scanBranchFileOverlaps(root, parsePorcelainV1Z)).overlappingFiles, report.overlappingFiles);
  git(root, ['worktree', 'lock', wt2]);
  fs.renameSync(wt2, wt2 + '-offline');
  try {
    const partial = await scanBranchFileOverlaps(root, parsePorcelainV1Z);
    assert.equal(partial.incomplete, true);
    assert.ok(partial.compactText.includes(wt2.split(path.sep).join('/')));
  } finally {
    fs.renameSync(wt2 + '-offline', wt2);
    git(root, ['worktree', 'unlock', wt2]);
  }
  git(root, ['checkout', '--detach', '--quiet']);
  git(wt2, ['checkout', '--detach', '--quiet']);
  assert.deepEqual((await scanBranchFileOverlaps(root, parsePorcelainV1Z)).overlappingFiles, [{
    file: 'alpha.ts', branches: [root, wt2].map(wt => 'detached (' + wt.split(path.sep).join('/') + ')').sort(),
  }]);
});

test('Bug 3: releaseFileLocksDetailed enforces 3-way semantics when sessionId and file are both given', () => {
  const proj = makeTempDir('loom-lock-proj-');
  const cache = makeTempDir('loom-lock-cache-');
  const ws = new ShadowWorkspace(proj, cache);

  acquireFileLocks(ws, { sessionId: 'A', caller: 'codex', files: ['a.ts', 'b.ts'] });
  acquireFileLocks(ws, { sessionId: 'B', caller: 'claude-code', files: ['c.ts'] });

  // Both sessionId + file: unlock ONLY a.ts for session A; b.ts stays locked!
  const res1 = releaseFileLocksDetailed(ws, { sessionId: 'A', file: 'a.ts' });
  assert.deepEqual(res1.releasedFiles, ['a.ts']);
  assert.deepEqual(
    res1.locks.map((l) => `${l.sessionId}:${l.file}`).sort(),
    ['A:b.ts', 'B:c.ts'],
  );

  // Wrong sessionId + file: releases nothing
  const res2 = releaseFileLocksDetailed(ws, { sessionId: 'B', file: 'b.ts' });
  assert.deepEqual(res2.releasedFiles, []);
  assert.equal(res2.locks.length, 2);

  // SessionId only: releases all locks of session A
  const res3 = releaseFileLocksDetailed(ws, { sessionId: 'A' });
  assert.deepEqual(res3.releasedFiles, ['b.ts']);
  assert.deepEqual(res3.locks.map((l) => l.file), ['c.ts']);
});

test('Bug 4: analyzeFileImpact resolves tsconfig paths aliases and warns on unresolved aliases', () => {
  const proj = makeTempDir('loom-impact-proj-');
  fs.mkdirSync(path.join(proj, 'src', 'core'), { recursive: true });
  fs.writeFileSync(
    path.join(proj, 'tsconfig.json'),
    JSON.stringify(
      {
        compilerOptions: {
          baseUrl: '.',
          paths: { '@core/*': ['src/core/*'] },
        },
      },
      null,
      2,
    ),
    'utf8',
  );
  fs.writeFileSync(path.join(proj, 'src', 'core', 'alpha.ts'), 'export const alpha = 1;\n', 'utf8');
  fs.writeFileSync(
    path.join(proj, 'src', 'use.ts'),
    "import { alpha } from '@core/alpha';\nimport { x } from '@missing/helper';\nexport const v = alpha + x;\n",
    'utf8',
  );

  const res = analyzeFileImpact(proj, 'src/core/alpha.ts');
  assert.deepEqual(res.importers, ['src/use.ts']);
  assert.equal(res.incomplete, true);
  assert.deepEqual(res.unresolvedAliases, ['@missing/helper']);
  assert.match(res.compactText, /incomplete/i);
});

test('MCP repo map respects Git ignore rules for untracked generated files', (t) => {
  const root = makeTempDir('loom-mcp-map-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  execFileSync('git', ['init', '--quiet'], { cwd: root });
  fs.writeFileSync(path.join(root, '.gitignore'), '*.generated.ts\n');
  fs.writeFileSync(path.join(root, 'api.generated.ts'), 'export const ignored = 1;');
  fs.writeFileSync(path.join(root, 'api.ts'), 'export const visible = 1;');
  const { compactText } = generateRepoMap(root);
  assert.match(compactText, /api\.ts/);
  assert.doesNotMatch(compactText, /api\.generated\.ts/);
});

test('repo map ranks focused paths before its 1200-file scan limit', (t) => {
  const root = makeTempDir('loom-map-focus-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'a-noise'));
  fs.mkdirSync(path.join(root, 'target'));
  for (let i = 0; i < 1200; i++) {
    fs.writeFileSync(path.join(root, 'a-noise', i + '.ts'), '');
  }
  fs.writeFileSync(path.join(root, 'target', 'target.ts'), 'export const target = 1;');

  function checkFocus() {
    const map = generateRepoMap(root, { focus: ['target'], tokenBudget: 200 });
    assert.match(map.compactText, /^target\/target\.ts \(\d+L\) :: target$/m);
    assert.equal(map.totalFiles, 1200);
  }
  checkFocus();
  execFileSync('git', ['init', '--quiet'], { cwd: root });
  execFileSync('git', ['add', 'target/target.ts'], { cwd: root });
  checkFocus();
});

test('a damaged todo store fails closed for reads and every mutation until restored', t => {
  const root = makeTempDir('loom-corrupt-todos-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const host = path.join(root, 'host');
  fs.mkdirSync(host);
  const ws = new ShadowWorkspace(host, path.join(root, 'cache'));
  const { id } = addWorkspaceTodo(ws, { title: 'original' });
  const file = path.join(ws.paths.rootDir, 'todos.json');
  const original = fs.readFileSync(file, 'utf8');
  for (const damaged of [original.slice(0, -8), '', 'null', '{}', '{"items":[],"nextSeq":null}', '[{}]']) {
    fs.writeFileSync(file, damaged);
    for (const operation of [
      () => listWorkspaceTodos(ws),
      () => addWorkspaceTodo(ws, { title: 'replacement' }),
      () => editWorkspaceTodo(ws, { id, title: 'edited' }),
      () => updateWorkspaceTodoStatus(ws, id, 'done'),
      () => deleteWorkspaceTodo(ws, id),
    ]) {
      assert.throws(operation, /原文件已保留/);
      assert.equal(fs.readFileSync(file, 'utf8'), damaged);
    }
  }
  fs.writeFileSync(file, original);
  assert.equal(addWorkspaceTodo(ws, { title: 'after restore' }).id, 'T-02');
});

test('same-label safety snapshots keep independently readable contents', async t => {
  const root = makeTempDir('loom-snapshots-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  git('init', '--quiet');
  git('config', 'user.email', 'qa@example.invalid');
  git('config', 'user.name', 'QA');
  const file = path.join(root, 'file');
  fs.writeFileSync(file, 'initial');
  git('add', 'file');
  git('commit', '-qm', 'fixture');
  t.mock.method(Date, 'now', () => 1800000000000);
  fs.writeFileSync(path.join(root, 'untracked.txt'), 'new');
  await assert.rejects(createGitSafetySnapshot(root), /未跟踪/);
  assert.equal(git('for-each-ref', 'refs/quiteer-snapshots'), '');
  fs.writeFileSync(file, 'first');
  const first = await createGitSafetySnapshot(root, 'checkpoint');
  fs.writeFileSync(file, 'second');
  const second = await createGitSafetySnapshot(root, 'checkpoint');
  assert.match(first.compactText, /未跟踪/);
  assert.notEqual(first.refName, second.refName);
  assert.equal(git('show', first.refName + ':file'), 'first');
  assert.equal(git('show', second.refName + ':file'), 'second');
  assert.equal(git('show', 'HEAD:file'), 'initial');
  assert.equal(git('stash', 'list'), '');
});

test('watch filter keeps tracked source in build, target and coverage while pruning generated output', async t => {
  const { createWatchFilter } = await import('../src/daemon/daemon.js');
  const root = makeTempDir('loom-watch-output-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root });
  git('init', '-q');
  fs.writeFileSync(path.join(root, '.gitignore'), 'packages/web/target/\n');
  for (const name of ['build', 'coverage', 'target']) {
    const dir = path.join(root, 'packages/web/src', name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'test.ts'), '');
  }
  git('add', '.');
  const ignored = createWatchFilter(root);
  for (const name of ['build', 'coverage', 'target']) assert.equal(ignored('packages/web/src/' + name + '/test.ts'), false);
  assert.equal(ignored('packages/web/target/generated.ts'), true);
  assert.equal(ignored('packages/web/node_modules/vendor/file.ts'), true);
});

test('impact resolves each real TS or Vue import to one target in its project', t => {
  const root = makeTempDir('loom-impact-mixed-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (name: string, body: string) => {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, body);
  };
  for (const app of ['a', 'b']) {
    write(app + '/tsconfig.json', JSON.stringify({ compilerOptions: { module: 'NodeNext',
      paths: { '@/*': ['./first/*', './second/*'], '@/exact': ['./exact'] } } }));
    for (const name of ['first/common', 'second/common', 'second/fallback', 'first/exact', 'exact']) write(app + '/' + name + '.ts', 'export const x=1');
    write(app + '/Page.vue', '<template>import "@/common"</template><script setup lang="ts">import {x} from "@/common"; import("@/fallback"); import "@/exact";</script>');
    write(app + '/index.cts', 'export {x} from "./value.cjs"; import "./Page.vue";');
    write(app + '/value.cts', 'export const x=1;');
    write(app + '/sample.ts', '// import "@/common";\nexport const example = \'import "@/exact";\';');
  }
  const users = (file: string) => analyzeFileImpact(root, file).importers;
  for (const app of ['a', 'b']) {
    for (const file of ['first/common', 'second/fallback', 'exact']) assert.deepEqual(users(app + '/' + file + '.ts'), [app + '/Page.vue']);
    for (const file of ['second/common', 'first/exact']) assert.deepEqual(users(app + '/' + file + '.ts'), []);
    for (const file of ['value.cts', 'Page.vue']) assert.deepEqual(users(app + '/' + file), [app + '/index.cts']);
  }
});

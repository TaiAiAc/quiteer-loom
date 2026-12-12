import { parsePorcelainV1Z } from '../src/tools/git-porcelain.js';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { analyzeFileImpact } from '../src/tools/file-impact.js';
import { scanBranchFileOverlaps } from '../../../plugins/git-safety/src/file-locks.js';
import { generateReleaseNotes } from '../src/tools/release-notes.js';
import { ShadowWorkspace } from '../src/workspace/shadow-workspace.js';

function fixture(t: TestContext) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-git-regression-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const repo = path.join(tmp, 'repo');
  fs.mkdirSync(repo);
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
  git(repo, 'init', '-b', 'trunk');
  git(repo, 'config', 'user.email', 'qa@example.invalid');
  git(repo, 'config', 'user.name', 'QA');
  return { tmp, repo, git };
}

test('impact includes tracked build and target callers while omitting ignored output', t => {
  const { repo, git } = fixture(t);
  fs.writeFileSync(path.join(repo, '.gitignore'), '/out/\n');
  fs.writeFileSync(path.join(repo, 'tsconfig.json'), '{"compilerOptions":{"moduleResolution":"nodenext","module":"nodenext"}}');
  fs.mkdirSync(path.join(repo, 'src'));
  fs.writeFileSync(path.join(repo, 'src/value.ts'), 'export const value = 1');
  for (const dir of ['src/build', 'src/target', 'out']) {
    fs.mkdirSync(path.join(repo, dir));
    const specifier = dir === 'out' ? '../src/value.js' : '../value.js';
    fs.writeFileSync(path.join(repo, dir, 'caller.ts'), 'export {value} from ' + JSON.stringify(specifier));
  }
  git(repo, 'add', '.');
  const result = analyzeFileImpact(repo, 'src/value.ts');
  assert.deepEqual(result.importers, ['src/build/caller.ts', 'src/target/caller.ts']);
  assert.equal(result.incomplete, false);
});

test('committed renames on trunk-based branches overlap edits at the old path', async t => {
  const { tmp, repo, git } = fixture(t);
  fs.writeFileSync(path.join(repo, 'old.ts'), 'base');
  git(repo, 'add', '.'); git(repo, 'commit', '-m', 'base');
  git(repo, 'update-ref', 'refs/remotes/origin/trunk', 'HEAD');
  git(repo, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/trunk');
  git(repo, 'config', 'diff.renames', 'true');
  const a = path.join(tmp, 'a'), b = path.join(tmp, 'b');
  git(repo, 'worktree', 'add', '-b', 'a', a); git(repo, 'worktree', 'add', '-b', 'b', b);
  git(a, 'mv', 'old.ts', 'new.ts'); git(a, 'commit', '-m', 'rename');
  fs.writeFileSync(path.join(b, 'old.ts'), 'edited');
  git(b, 'commit', '-am', 'edit');
  const report = await scanBranchFileOverlaps(repo, parsePorcelainV1Z);
  assert.equal(report.incomplete, false);
  assert.deepEqual(report.overlappingFiles, [{ file: 'old.ts', branches: ['a', 'b'] }]);
  git(repo, 'symbolic-ref', '--delete', 'refs/remotes/origin/HEAD');
  assert.equal((await scanBranchFileOverlaps(repo, parsePorcelainV1Z)).incomplete, true);
});

test('porcelain preserves whitespace and native path identity on both sides of renames and copies', () => {
  const raw = 'R  new\\path.ts \0 old\\path.ts\0 C next\\copy.ts\0src\\original.ts\0';
  assert.deepEqual(parsePorcelainV1Z(raw), process.platform === 'win32'
    ? ['new/path.ts ', ' old/path.ts', 'next/copy.ts', 'src/original.ts']
    : ['new\\path.ts ', ' old\\path.ts', 'next\\copy.ts', 'src\\original.ts']);
});

test('worktrees and release notes distinguish literal backslashes from POSIX directories', {
  skip: process.platform === 'win32',
}, async t => {
  const { tmp, repo, git } = fixture(t);
  const literal = 'src/name\\part.ts', nested = 'src/name/part.ts';
  fs.mkdirSync(path.join(repo, 'src/name'), { recursive: true });
  for (const file of [literal, nested]) fs.writeFileSync(path.join(repo, file), 'base');
  git(repo, 'add', '.'); git(repo, 'commit', '-m', 'base');
  git(repo, 'branch', '-m', 'main');
  const a = path.join(tmp, 'a'), b = path.join(tmp, 'b');
  git(repo, 'worktree', 'add', '-b', 'a', a); git(repo, 'worktree', 'add', '-b', 'b', b);
  const overlaps = async () => {
    const report = await scanBranchFileOverlaps(repo, parsePorcelainV1Z);
    assert.equal(report.incomplete, false);
    return report.overlappingFiles;
  };

  fs.writeFileSync(path.join(a, literal), 'a');
  fs.writeFileSync(path.join(b, nested), 'b');
  assert.deepEqual(await overlaps(), []);
  fs.writeFileSync(path.join(b, nested), 'base');
  fs.writeFileSync(path.join(b, literal), 'b');
  const expected = [{ file: literal, branches: ['a', 'b'] }];
  assert.deepEqual(await overlaps(), expected);
  git(a, 'commit', '-am', 'edit literal');
  assert.deepEqual(await overlaps(), expected);

  fs.writeFileSync(path.join(b, nested), 'b');
  const ws = new ShadowWorkspace(b, path.join(tmp, 'cache'));
  const release = generateReleaseNotes(b, ws);
  assert.deepEqual(release.changedFiles.toSorted(), [nested, literal]);
  assert.match(release.markdown, /变更文件数：2/);
  git(b, 'commit', '-am', 'edit both');
  assert.deepEqual(generateReleaseNotes(b, ws, 'main').changedFiles.toSorted(), [nested, literal]);
});

test('release notes preserve an empty explicit range and reject an invalid base', t => {
  const { tmp, repo, git } = fixture(t);
  const ws = new ShadowWorkspace(repo, path.join(tmp, 'cache'));
  fs.writeFileSync(path.join(repo, 'draft.vue'), 'one');
  git(repo, 'add', '.'); git(repo, 'commit', '-m', 'base');
  const nonGit = path.join(tmp, 'outside');
  fs.mkdirSync(nonGit);
  const local = generateReleaseNotes(nonGit, new ShadowWorkspace(nonGit, path.join(tmp, 'cache')));
  assert.match(local.markdown, /仅汇总本地待办与任务/);
  const base = git(repo, 'rev-parse', 'HEAD');
  fs.writeFileSync(path.join(repo, 'shipped.vue'), 'two');
  git(repo, 'add', '.'); git(repo, 'commit', '-m', 'shipped');
  fs.writeFileSync(path.join(repo, 'draft.vue'), 'local change');
  git(repo, 'add', 'draft.vue');
  assert.deepEqual(generateReleaseNotes(repo, ws, base).changedFiles, ['shipped.vue']);
  const empty = generateReleaseNotes(repo, ws, 'HEAD');
  assert.deepEqual(empty.changedFiles, []);
  assert.doesNotMatch(empty.markdown, /draft\.vue/);
  assert.throws(() => generateReleaseNotes(repo, ws, 'no-such-ref'), /无效的发布基线/);
  assert.deepEqual(generateReleaseNotes(repo, ws).changedFiles, ['draft.vue']);
});

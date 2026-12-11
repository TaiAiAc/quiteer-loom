import assert from 'node:assert/strict';
import test from 'node:test';
import { extractFilesFromHookPayload } from '../src/cli/shadow-check.js';
import { parseOxlintJsonOutput } from '../../plugins/frontend-diagnostics/src/oxlint-engine.js';
import { TscWatchStreamParser } from '../../plugins/frontend-diagnostics/src/typecheck-engine.js';

test('parseOxlintJsonOutput parses standard oxlint JSON diagnostics', () => {
  const sample = JSON.stringify({
    diagnostics: [
      {
        filename: 'src/utils/math.ts',
        code: 'eslint(no-debugger)',
        message: '`debugger` statement is not allowed',
        severity: 'error',
        labels: [{ span: { line: 5, column: 3 } }],
      },
    ],
  });

  const res = parseOxlintJsonOutput(sample, '/repo');
  assert.equal(res.length, 1);
  assert.equal(res[0].file, 'src/utils/math.ts');
  assert.equal(res[0].line, 5);
  assert.equal(res[0].column, 3);
  assert.equal(res[0].code, 'eslint(no-debugger)');
  assert.equal(res[0].severity, 'error');
});

test('TscWatchStreamParser parses multi-chunk TS 7.1 watch output and detects fallback codes', () => {
  const parser = new TscWatchStreamParser('/repo', 'ts7');

  const b1 = parser.feed(
    [
      '[20:10:01] Starting compilation in watch mode...',
      "src/App.vue(12,5): error TS2322: Type 'string' is not assignable to type 'number'.",
      "  Type 'string' is not assignable to type 'number'.",
      '[20:10:01] Found 1 error. Watching for file changes.',
      '',
    ].join('\n'),
  );

  assert.equal(b1.length, 1);
  assert.equal(b1[0].requiresFallback, false);
  assert.equal(b1[0].diagnostics.length, 1);
  assert.equal(b1[0].diagnostics[0].file, 'src/App.vue');
  assert.equal(b1[0].diagnostics[0].code, 'TS2322');

  // 测试 TS18075 触发降级标志
  const b2 = parser.feed(
    [
      '[20:10:05] File change detected. Starting incremental compilation...',
      "tsconfig.shadow.json(9,18): error TS18075: The content mapper package '@vue/content-mapper' could not be resolved.",
      '[20:10:05] Found 1 error. Watching for file changes.',
      '',
    ].join('\n'),
  );

  assert.equal(b2.length, 1);
  assert.equal(b2[0].requiresFallback, true);
  assert.match(b2[0].fallbackReason ?? '', /TS18075/);
});

test('extractFilesFromHookPayload supports Claude Code and Cursor hook JSON shapes', () => {
  const files = extractFilesFromHookPayload(
    JSON.stringify({
      tool_name: 'Edit',
      tool_input: { file_path: 'src/components/Header.vue' },
    }),
  );
  assert.deepEqual(files, ['src/components/Header.vue']);
});

test('TscWatchStreamParser reports a TS2322 wrong-edit typo', () => {
  const parser = new TscWatchStreamParser('/repo', 'vue-tsc');
  const batches = parser.feed(
    [
      'Starting compilation in watch mode...',
      "src/index.ts(1,14): error TS2322: Type 'string' is not assignable to type 'number'.",
      'Found 1 error. Watching for file changes.',
      '',
    ].join('\n'),
  );

  assert.equal(batches.length, 1);
  assert.equal(batches[0].diagnostics.length, 1);
  assert.equal(batches[0].diagnostics[0].file, 'src/index.ts');
  assert.equal(batches[0].diagnostics[0].line, 1);
  assert.equal(batches[0].diagnostics[0].column, 14);
  assert.equal(batches[0].diagnostics[0].code, 'TS2322');
  assert.match(batches[0].diagnostics[0].message, /Type 'string' is not assignable to type 'number'/);
  assert.equal(batches[0].diagnostics[0].severity, 'error');
});

test('TscWatchStreamParser keeps filename-less TS2688 as a project-level diagnostic', () => {
  const parser = new TscWatchStreamParser('/repo', 'vue-tsc');
  const batches = parser.feed(
    [
      'Starting compilation in watch mode...',
      "error TS2688: Cannot find type definition file for 'not-a-real-types-pkg-ql-verify'.",
      '  The file is in the program because:',
      "    Entry point of type library 'not-a-real-types-pkg-ql-verify' specified in compilerOptions",
      'Found 1 error. Watching for file changes.',
      '',
    ].join('\n'),
  );

  assert.equal(batches.length, 1);
  assert.equal(batches[0].reportedErrorCount, 1);
  assert.equal(batches[0].diagnostics.length, 1);
  const diag = batches[0].diagnostics[0];
  assert.equal(diag.file, '<project>');
  assert.equal(diag.line, 0);
  assert.equal(diag.column, 0);
  assert.equal(diag.code, 'TS2688');
  assert.equal(diag.severity, 'error');
  assert.match(diag.message, /Cannot find type definition file for 'not-a-real-types-pkg-ql-verify'/);
  assert.match(diag.message, /not-a-real-types-pkg-ql-verify/);
});

test('invalid or fileless oxlint reports cannot be mistaken for a clean scan', () => {
  for (const bad of ['', '{"diagnostics":', '{}', '{"diagnostics":[{"message":"bad config"}]}']) {
    assert.deepEqual(parseOxlintJsonOutput(bad, '/repo'), []);
    assert.throws(() => parseOxlintJsonOutput(bad, '/repo', true));
  }
  assert.deepEqual(parseOxlintJsonOutput('{"diagnostics":[]}', '/repo'), []);
});

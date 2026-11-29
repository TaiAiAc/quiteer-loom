import assert from 'node:assert/strict';
import test from 'node:test';
import { formatDiagnosticsCompact } from '../src/diagnostics/formatter.js';
import { DiagnosticsStore } from '../src/diagnostics/store.js';

test('DiagnosticsStore isolates buckets by source, deduplicates, and formats compactly', () => {
  const store = new DiagnosticsStore('/repo');

  store.replaceSourceDiagnostics('ts7', [
    {
      file: '/repo/src/App.vue',
      line: 12,
      column: 5,
      code: 'TS2322',
      message: "Type 'string' is not assignable to type 'number'.",
      severity: 'error',
      source: 'ts7',
    },
  ]);

  store.replaceFilesForSource('oxlint', ['src/App.vue'], [
    {
      file: 'src/App.vue',
      line: 18,
      column: 10,
      code: 'eslint/no-unused-vars',
      message: "'count' is declared but never used.",
      severity: 'warning',
      source: 'oxlint',
    },
    // 重复项应被去重
    {
      file: 'src/App.vue',
      line: 18,
      column: 10,
      code: 'eslint/no-unused-vars',
      message: "'count' is declared but never used.",
      severity: 'warning',
      source: 'oxlint',
    },
  ]);

  const list = store.query({ files: ['src/App.vue'] });
  assert.equal(list.length, 2);
  assert.equal(list[0].code, 'TS2322');
  assert.equal(list[1].code, 'eslint/no-unused-vars');

  const compact = formatDiagnosticsCompact(list);
  assert.equal(
    compact,
    [
      '# src/App.vue (1E 1W)',
      "12:5 [TS2322] Type 'string' is not assignable to type 'number'.",
      "18:10 [eslint/no-unused-vars] (warn) 'count' is declared but never used.",
    ].join('\n'),
  );

  // 清空 oxlint 报错不影响 ts7 报错
  store.replaceFilesForSource('oxlint', ['src/App.vue'], []);
  assert.equal(store.query().length, 1);
  assert.equal(store.query()[0].source, 'ts7');
});

test('DiagnosticsStore retains filename-less TS2688 as a project-level diagnostic', () => {
  const store = new DiagnosticsStore('/repo');

  store.replaceSourceDiagnostics('vue-tsc', [
    {
      file: '<project>',
      line: 0,
      column: 0,
      code: 'TS2688',
      message: "Cannot find type definition file for 'not-a-real-types-pkg-ql-verify'. The file is in the program because: Entry point of type library 'not-a-real-types-pkg-ql-verify' specified in compilerOptions",
      severity: 'error',
      source: 'vue-tsc',
    },
  ]);

  const all = store.query({ maxItems: 0 });
  assert.equal(all.length, 1);
  assert.equal(all[0].file, '<project>');
  assert.equal(all[0].line, 0);
  assert.equal(all[0].column, 0);
  assert.equal(all[0].code, 'TS2688');
  assert.match(all[0].message, /not-a-real-types-pkg-ql-verify/);

  const summary = store.summarize(all);
  assert.equal(summary.errorCount, 1);

  // Project-level errors remain visible even when a file filter is set
  const filtered = store.query({ files: ['src/index.ts'] });
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].code, 'TS2688');

  const compact = formatDiagnosticsCompact(all);
  assert.match(compact, /TS2688/);
  assert.match(compact, /not-a-real-types-pkg-ql-verify/);
  assert.doesNotMatch(compact, /OK: 0 diagnostics/);
});

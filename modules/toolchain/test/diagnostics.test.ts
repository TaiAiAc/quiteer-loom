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

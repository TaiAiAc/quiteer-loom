import assert from 'node:assert/strict';
import test from 'node:test';
import type { AgentCaller, UnifiedDiagnostic } from '@shadow/protocol';
import { TelemetryTracker } from '../src/telemetry/tracker.js';

function diagnostic(file: string, message = 'Repeated type error'): UnifiedDiagnostic {
  return { file, message, code: 'TS2322', line: 1, column: 1, severity: 'error', source: 'vue-tsc' };
}

function check(tracker: TelemetryTracker, diagnostics: UnifiedDiagnostic[], caller: AgentCaller = 'codex', files?: string[]) {
  return tracker.record({ caller, tool: 'get_diagnostics', files, diagnostics, durationMs: 1,
    errorCount: diagnostics.length, warningCount: 0 });
}

test('dependency declaration errors remain visible in telemetry without raising loop alerts', () => {
  const tracker = new TelemetryTracker();
  const dependencyErrors = [
    diagnostic('node_modules/.pnpm/vue@3/node_modules/vue/index.d.ts'),
    diagnostic('C:\\repo\\packages\\app\\NODE_MODULES\\vue\\index.d.ts'),
    diagnostic('.pnpm/vue/index.d.ts'),
    diagnostic('.yarn/cache/types/index.d.ts'),
    diagnostic('packages/app/bower_components/types/index.d.ts'),
  ];
  for (let run = 0; run < 4; run++) {
    assert.equal(check(tracker, dependencyErrors).status, 'errors');
  }
  const snapshot = tracker.getSnapshot(dependencyErrors.length);
  assert.deepEqual(snapshot.loopAlerts, []);
  assert.equal(snapshot.convergenceHistory.at(-1)?.errorCount, dependencyErrors.length);
});

test('a source error raises an alert on the third check, counting every check once per file', () => {
  const tracker = new TelemetryTracker();
  const one = diagnostic('src/node_modules_helpers/a.ts');
  const two = diagnostic('src/b.ts');
  const repeated = [one, { ...one, line: 9 }, two];
  assert.equal(check(tracker, repeated).status, 'errors');
  assert.equal(check(tracker, repeated).status, 'errors');
  assert.deepEqual(tracker.getSnapshot(3).loopAlerts, []);
  assert.equal(check(tracker, repeated).status, 'loop-warning');
  check(tracker, [two], 'codex', [two.file]);

  const [alert, ...others] = tracker.getSnapshot(3).loopAlerts;
  assert.deepEqual(others, []);
  assert.deepEqual(alert, {
    file: two.file, code: two.code, message: two.message, repeatCount: 4,
    lastCaller: 'codex', lastSeenAt: tracker.getSnapshot(3).recentEvents[0].timestamp, affectedFileCount: 2,
  });

  check(tracker, [], 'cursor', [two.file]);
  assert.equal(tracker.getSnapshot(1).loopAlerts[0].affectedFileCount, 1);
  check(tracker, []);
  assert.deepEqual(tracker.getSnapshot(0).loopAlerts, []);
});

test('different callers and different messages sharing a code have independent streaks', () => {
  const tracker = new TelemetryTracker();
  const one = diagnostic('src/a.ts');
  const two = diagnostic('src/a.ts', 'Different type error');
  check(tracker, [one, two]);
  check(tracker, [one, two]);
  assert.equal(check(tracker, [one, two], 'cursor').status, 'errors');
  assert.equal(check(tracker, [one, two]).status, 'loop-warning');
  assert.deepEqual(tracker.getSnapshot(2).loopAlerts.map(alert => [alert.lastCaller, alert.message, alert.repeatCount]), [
    ['codex', one.message, 3], ['codex', two.message, 3],
  ]);
  check(tracker, [one, two], 'cursor');
  check(tracker, [one], 'cursor');
  assert.equal(tracker.getSnapshot(2).loopAlerts.filter(alert => alert.lastCaller === 'cursor').length, 1);
});

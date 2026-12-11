import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { collectTypecheckFreshCutoffMs, safeMtimeMs, FreshCycleGate } from '../../plugins/frontend-diagnostics/src/fresh-cycle-gate.js';

test('FreshCycleGate binds a fresh read to the save-overwrite cycle, not a previous one', async () => {
  const gate = new FreshCycleGate();

  // Previous clean cycle completed before the typo was saved.
  gate.onWatchStart(1_000);
  gate.onBatchComplete(1_100);
  assert.equal(gate.isBoundTo(1_200), false);

  // Immediate fresh after a typo save at t=1200 must not accept the earlier empty cycle.
  const typoWait = gate.waitForCutoff(1_200, 1_000);
  let typoResolved: boolean | undefined;
  void typoWait.then((bound) => {
    typoResolved = bound;
  });
  await Promise.resolve();
  assert.equal(typoResolved, undefined);

  // A cycle already in flight when the typo was saved is still the previous round.
  gate.onWatchStart(1_150);
  gate.onBatchComplete(1_250);
  await Promise.resolve();
  assert.equal(typoResolved, undefined);
  assert.equal(gate.isBoundTo(1_200), false);

  // The cycle that starts after the typo save is the bound round (wrong-edit surfaces).
  gate.onWatchStart(1_260);
  gate.onBatchComplete(1_300);
  assert.equal(await typoWait, true);
  assert.equal(typoResolved, true);
  assert.equal(gate.isBoundTo(1_200), true);

  // Immediate fresh after a fix save at t=1400 must not return lingering TS2322
  // from the typo cycle that started at 1260.
  const fixWait = gate.waitForCutoff(1_400, 1_000);
  let fixResolved: boolean | undefined;
  void fixWait.then((bound) => {
    fixResolved = bound;
  });
  await Promise.resolve();
  assert.equal(gate.isBoundTo(1_400), false);
  assert.equal(fixResolved, undefined);

  gate.onWatchStart(1_410);
  gate.onBatchComplete(1_450);
  assert.equal(await fixWait, true);
  assert.equal(fixResolved, true);
  assert.equal(gate.isBoundTo(1_400), true);
});

test('vue-tsc generated declarations do not invalidate their producing batch, but subsequent changes do', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-vue-stamps-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, 'node_modules/.vue-global-types/vue_3.5_0_0_0.d.ts');
  fs.mkdirSync(path.dirname(file), {recursive:true});
  fs.writeFileSync(file, 'type Global = string');
  const generated = new Map([[file, safeMtimeMs(file)]]);
  const cutoff = () => collectTypecheckFreshCutoffMs(root, [], new Set([file]), generated);
  assert.equal(cutoff(), 0);
  const future = new Date(Date.now() + 2000);
  fs.utimesSync(file, future, future);
  assert.ok(cutoff() >= future.getTime() - 1);
  fs.rmSync(file);
  assert.ok(cutoff() > 0);
});


test('a fresh read rechecks the cutoff when the compiler finishes writing its own input', async () => {
  const gate = new FreshCycleGate();
  gate.onWatchStart(100);
  let cutoff = 120;
  const pending = gate.waitForCutoff(() => cutoff, 1_000);
  cutoff = 90;
  gate.onBatchComplete(140);
  assert.equal(await pending, true);
});

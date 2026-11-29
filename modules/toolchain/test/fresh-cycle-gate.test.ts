import assert from 'node:assert/strict';
import test from 'node:test';
import { FreshCycleGate } from '../src/engines/fresh-cycle-gate.js';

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

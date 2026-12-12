import assert from 'node:assert/strict';
import { test } from 'node:test';
import { activePaletteCommand } from '../modules/palette-selection';
import { canCreateGitSnapshot } from '../modules/snapshot-availability';

const snapshot = { id: 'snapshot' };
const history = { id: 'history' };

test('#206 empty or whitespace query has no implicit command, even if the first result changes', () => {
  for (const options of [[snapshot, history], [history], [history, snapshot]]) {
    assert.equal(activePaletteCommand('', options), undefined);
    assert.equal(activePaletteCommand('  ', options), undefined);
  }
  assert.equal(activePaletteCommand('', [snapshot, history], 'history'), history);
  assert.equal(activePaletteCommand('', [history], 'snapshot'), undefined);
  assert.equal(activePaletteCommand('操作记录', [history]), history);
  assert.equal(activePaletteCommand('快照', [history], 'snapshot'), undefined);
});

test('#206 snapshot requires an enabled plugin and ready daemon for the current workspace', () => {
  const root = '/tmp/workspace-a';
  assert.equal(canCreateGitSnapshot(root, root, true, false), true);
  assert.equal(canCreateGitSnapshot(root, undefined, true, false), false);
  assert.equal(canCreateGitSnapshot(root, root, true, true), false);
  assert.equal(canCreateGitSnapshot(root, root, false, false), false);
  assert.equal(canCreateGitSnapshot('/tmp/workspace-b', root, true, false), false);
  assert.equal(canCreateGitSnapshot('', root, true, false), false);
  assert.equal(canCreateGitSnapshot('C:\\工作区\\demo\\', 'c:/工作区/demo', true, false), true);
});

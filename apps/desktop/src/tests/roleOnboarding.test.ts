import assert from 'node:assert/strict';
import { test } from 'node:test';
import { effectScope, nextTick, ref } from 'vue';
import { useRoleOnboarding } from '../composables/useRoleOnboarding';
import { ROLE_PRESETS } from '../modules/pluginCatalogMeta';

for (const initial of ['project-A', '']) {
  test('dismissing onboarding queues zero plugin mutations with project ' + (initial || 'not yet selected'), async () => {
    const project = ref(initial);
    const scope = effectScope();
    const requests: string[] = [];
    try {
      const flow = scope.run(() => useRoleOnboarding(() => project.value, () => true, async preset => {
        requests.push(project.value + '/' + preset.id);
      }))!;
      flow.open.value = true;
      flow.dismiss();
      await nextTick();
      assert.equal(flow.open.value, false);
      assert.equal(flow.pendingPreset.value, '');
      project.value = 'project-B';
      await nextTick();
      assert.deepEqual(requests, []);
      flow.select(ROLE_PRESETS[0]);
      await nextTick();
      assert.deepEqual(requests, ['project-B/general-product']);
    } finally { scope.stop(); }
  });
}

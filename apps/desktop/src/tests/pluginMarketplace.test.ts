import { PLUGIN_SECRET_MASK, type LoomPluginManifest, type PluginListItem, type PluginRuntimeState } from '@shadow/protocol';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { effectScope, ref } from 'vue';
import { usePluginMarketplace } from '../composables/usePluginMarketplace';
import { useRoleOnboarding } from '../composables/useRoleOnboarding';
import { usePresetChoice } from '../composables/usePresetChoice';
import { ROLE_PRESETS } from '../modules/pluginCatalogMeta';
import { historyPluginDisabled, inputType, installChecks, pluginSurfaces, runtimeAction, workspacePageTabs } from '../modules/pluginMarketplace';
import { createPluginMarketplaceApi, type MarketplaceSnapshot } from '../services/pluginMarketplaceApi';

import fs from 'node:fs';
import { createMarketplaceMock } from '../services/pluginMarketplaceMock';

function previewApi() {
  const descriptors = ['modules/plugins', 'plugins'].flatMap(dir => fs.readdirSync(dir)
    .map(name => dir + '/' + name + '/plugin.json').filter(file => fs.existsSync(file))
    .map(file => JSON.parse(fs.readFileSync(file, 'utf8'))));
  return createPluginMarketplaceApi(null, createMarketplaceMock(descriptors));
}
const root = 'C:/fixtures/workspace-a';

test('the catalog supports the L1, L2 and L3 interaction branches', async () => {
  const api = previewApi();
  const { snapshot } = await api.request(root, { action: 'snapshot' });
  const inline = snapshot.plugins.find(plugin => plugin.id === 'context7')!;
  const graphify = snapshot.plugins.find(plugin => plugin.id === 'graphify')!;
  const feishu = snapshot.plugins.find(plugin => plugin.id === 'quiteer-plugin-feishu-tables')!;
  assert.deepEqual([inline, graphify, feishu].map(plugin => pluginSurfaces[plugin.uiSurface].actions),
    ['inline', 'details', 'workspace']);
  assert.equal(installChecks(inline).length, 0);
  assert.equal((await api.request(root, { action: 'details', pluginId: graphify.id })).details?.configSchema.length, 3);
});

test('only enabled L3 plugins produce navigation entries, scoped to a workspace', async () => {
  const api = previewApi();
  const { snapshot } = await api.request(root, { action: 'snapshot' });
  assert.deepEqual(workspacePageTabs(snapshot.plugins), ['sources-feishu', 'sources-lanhu']);
  const disabled = await api.request(root, { action: 'set-enabled', pluginId: 'quiteer-plugin-feishu-tables', enabled: false });
  assert.deepEqual(workspacePageTabs(disabled.snapshot.plugins), ['sources-lanhu']);
  const another = await api.request('C:/fixtures/workspace-b', { action: 'snapshot' });
  assert.deepEqual(workspacePageTabs(another.snapshot.plugins), ['sources-feishu', 'sources-lanhu']);
  const enabled = await api.request(root, { action: 'set-enabled', pluginId: 'quiteer-plugin-feishu-tables', enabled: true });
  assert.deepEqual(workspacePageTabs(enabled.snapshot.plugins), ['sources-feishu', 'sources-lanhu']);
});

test('secret fields use a password input until explicitly revealed', () => {
  const field = { key: 'token', label: '令牌', type: 'string', secret: true } as const;
  assert.equal(inputType(field, false), 'password');
  assert.equal(inputType(field, true), 'text');
  assert.equal(inputType(field, false), 'password');
  assert.equal(inputType({ ...field, secret: false }, false), 'text');
});

test('circuit recovery changes the available action and leaves a log record', async () => {
  const api = previewApi();
  const pluginId = 'graphify';
  const entry = (snapshot: MarketplaceSnapshot) => snapshot.plugins.find(plugin => plugin.id === pluginId)!;
  const { snapshot } = await api.request(root, { action: 'snapshot' });
  assert.equal(entry(snapshot).status, 'circuit_open');
  assert.equal(runtimeAction(entry(snapshot))?.action, 'recover');
  const recovered = await api.request(root, { action: 'recover', pluginId });
  assert.equal(entry(recovered.snapshot).status, 'idle');
  assert.equal(runtimeAction(entry(recovered.snapshot))?.action, 'restart');
  await assert.rejects(api.request(root, { action: 'recover', pluginId }), /当前状态/);
  const history = await api.request(root, { action: 'logs', pluginId });
  assert.match(history.logs![0].message, /熔断已解除/);
});

test('real v1 replies align all 11 commands, runtime state, route and redacted config', async () => {
  const drawer: LoomPluginManifest = {
    manifestVersion: 1, id: 'checks', name: 'Checks', version: '1.0.0', description: 'Fixture',
    category: 'dev-diagnostics', tags: ['test'], recommendedForStacks: ['vue'], runtimeMode: 'external-cli',
    uiSurface: 'drawer', capabilities: [{ kind: 'mcp', name: 'checks_query' }],
    configSchema: [{ key: 'token', type: 'string', label: 'Token', secret: true }],
  };
  const feishu: LoomPluginManifest = {
    ...drawer, capabilities: [], id: 'quiteer-plugin-feishu-tables', name: '真实飞书', category: 'collaboration', uiSurface: 'workspace-page',
    workspaceRoute: { routeId: 'quiteer-plugin-feishu-tables', label: '飞书', icon: 'lucide:table-2' },
  };
  const list: PluginListItem[] = [
    { manifest: drawer, category: drawer.category, enabled: true, doctor: { status: 'fail', pass: 0, warn: 0, fail: 1 }, recommended: true, matchedStacks: ['vue'] },
    { manifest: feishu, category: feishu.category, enabled: true, doctor: null, recommended: false, matchedStacks: [] },
  ];
  const state: PluginRuntimeState = {
    id: drawer.id, status: 'circuit_open', runtimeMode: 'external-cli', lastLatencyMs: 80, p50LatencyMs: 41,
    cachePath: '/external/checks', cacheBytes: 512, consecutiveFailures: 3,
    lastError: { code: 'PLUGIN_TIMEOUT', message: 'Timed out.', incomplete: true },
  };
  const requests: [string, object][] = [];
  let stored = 'deliberately-unmasked-fixture';
  let syncConflict = false;
  const api = createPluginMarketplaceApi(async (name, args) => {
    requests.push([name, args]);
    switch (name) {
      case 'plugin_list': return { ok: true, result: list };
      case 'plugin_status': return { ok: true, result: {
        kpis: { total: 2, idle: 0, running: 1, degraded: 0, circuit_open: 1, disabled: 0, cacheBytes: 512 },
        plugins: [state, { ...state, id: feishu.id, status: list[1].enabled ? 'running' : 'disabled', cacheBytes: 0 }],
        recentInvocations: [{ timestamp: '2026-12-09T00:00:00Z', caller: 'cli', pluginId: drawer.id,
          toolName: 'checks_query', durationMs: 80, status: 'blocked', summary: 'Circuit open.' }],
      } };
      case 'plugin_doctor': return { ok: false, code: 'PLUGIN_DOCTOR_FAILED', message: 'Missing dependency.', incomplete: true,
        doctor: { id: drawer.id, status: 'fail', checks: [{ key: 'cli', label: 'CLI', status: 'fail',
          detail: 'Binary missing.', installCmd: 'install test-fixture' }] } };
      case 'plugin_enable':
      case 'plugin_disable':
        list[1].enabled = name === 'plugin_enable';
        if (syncConflict) return {
          ok: false, code: 'PLUGIN_CONFIG_INVALID', message: '工作区已停用，Harness 同步失败', incomplete: true,
          toggle: { workspaceUpdated: true, enabled: false, harnessSync: 'failed' },
        };
        return { ok: true, result: { ...state, id: feishu.id, status: list[1].enabled ? 'idle' : 'disabled' } };
      case 'plugin_config_set':
        assert.deepEqual(args, { projectRoot: root, id: drawer.id, key: 'token', value: 'new-secret' });
        stored = PLUGIN_SECRET_MASK;
        return { ok: true, result: { id: drawer.id, values: { token: stored } } };
      case 'plugin_config_get': return { ok: true, result: { id: drawer.id, values: { token: stored } } };
      case 'plugin_cache_clear':
        state.cacheBytes = 0;
        return { ok: true, result: state };
      case 'plugin_recover':
      case 'plugin_restart':
        state.status = 'idle';
        return { ok: true, result: state };
      case 'plugin_logs': return { ok: true, result: [{ timestamp: '2026-12-09T00:00:00Z', level: 'info', message: 'Plugin circuit reset.' }] };
    }
  });

  const initial = await api.request(root, { action: 'snapshot' });
  assert.equal(initial.source, 'ipc');
  assert.equal(initial.snapshot.kpis?.circuit_open, 1);
  assert.deepEqual(initial.snapshot.stack, ['vue']);
  assert.equal(initial.snapshot.plugins[0].latestMs, 80);
  assert.equal(initial.snapshot.plugins[0].p50Ms, 41);
  assert.equal(initial.snapshot.plugins[0].statusDetail, 'Timed out.');
  assert.equal(initial.snapshot.calls[0].status, 'blocked');
  assert.equal(initial.snapshot.calls[0].tool, 'checks_query');
  assert.deepEqual(workspacePageTabs(initial.snapshot.plugins), ['sources-feishu']);
  list[0].enabled = false;
  state.status = 'degraded';
  state.lastError = { code: 'PLUGIN_STORAGE_ERROR', message: 'Cache unreadable', incomplete: true };
  for (let i = 0; i < 3; i++) {
    const snapshot = (await api.request(root, { action: 'snapshot' })).snapshot;
    assert.equal(snapshot.plugins[0].enabled, false);
    assert.equal(snapshot.plugins[0].lastError?.code, 'PLUGIN_STORAGE_ERROR');
  }
  list[0].enabled = true;
  const checked = await api.request(root, { action: 'doctor', pluginId: drawer.id });
  assert.match(checked.warning!, /PLUGIN_DOCTOR_FAILED/);
  assert.equal(installChecks(checked.snapshot.plugins[0])[0].installCommand, 'install test-fixture');
  syncConflict = true;
  const disabled = await api.request(root, { action: 'set-enabled', pluginId: feishu.id, enabled: false });
  assert.match(disabled.warning!, /PLUGIN_CONFIG_INVALID.*工作区已停用.*Harness/);
  syncConflict = false;
  assert.deepEqual(workspacePageTabs(disabled.snapshot.plugins), []);
  await api.request(root, { action: 'set-enabled', pluginId: feishu.id, enabled: true });
  const details = (await api.request(root, { action: 'details', pluginId: drawer.id })).details!;
  assert.equal(details.config.token, PLUGIN_SECRET_MASK);
  assert.equal(details.cachePath, state.cachePath);
  assert.deepEqual(details.capabilities, ['mcp · checks_query']);
  assert.equal(details.aiTools, undefined);
  const saved = await api.request(root, { action: 'save-config', pluginId: drawer.id, config: { token: 'new-secret' } });
  assert.equal(saved.details?.config.token, PLUGIN_SECRET_MASK);
  await api.request(root, { action: 'clear-cache', pluginId: drawer.id });
  const recovered = await api.request(root, { action: 'recover', pluginId: drawer.id });
  assert.equal(recovered.snapshot.plugins[0].status, 'idle');
  await api.request(root, { action: 'restart', pluginId: drawer.id });
  const logs = await api.request(root, { action: 'logs', pluginId: drawer.id });
  assert.equal(logs.logs?.[0].message, 'Plugin circuit reset.');
  assert.deepEqual(requests.slice(0, 2), [['plugin_list', { projectRoot: root }], ['plugin_status', { projectRoot: root }]]);
  assert.ok(requests.some(([name, args]) => name === 'plugin_logs' && 'id' in args && args.id === drawer.id
    && 'tail' in args && args.tail === 100));
  assert.deepEqual(new Set(requests.map(([name]) => name)), new Set(['plugin_list', 'plugin_status', 'plugin_doctor',
    'plugin_enable', 'plugin_disable', 'plugin_config_get', 'plugin_config_set', 'plugin_cache_clear', 'plugin_logs',
    'plugin_restart', 'plugin_recover']));
});

test('missing Tauri commands, structured failures and malformed replies never become demo data', async () => {
  const nativeError = createPluginMarketplaceApi(async () => { throw new Error('Command plugin_list not found'); });
  await assert.rejects(nativeError.request(root, { action: 'snapshot' }), /not found/);
  const offline = createPluginMarketplaceApi(async () => ({
    ok: false, code: 'PLUGIN_RUNTIME_UNAVAILABLE', message: 'daemon disconnected', incomplete: true,
  }));
  await assert.rejects(offline.request(root, { action: 'snapshot' }), /PLUGIN_RUNTIME_UNAVAILABLE.*daemon disconnected/);
  const invalid = createPluginMarketplaceApi(async () => ({ ok: true, version: 1, snapshot: {} }));
  await assert.rejects(invalid.request(root, { action: 'snapshot' }), /插件协议 v1 不匹配/);
});

test('Sentry uses the backend category and is discoverable from development presets without a top tab', async () => {
  const { metaFor, ROLE_PRESETS } = await import('../modules/pluginCatalogMeta');
  const { pluginIssue } = await import('../modules/pluginMarketplace');
  const { snapshot } = await previewApi().request(root, { action: 'snapshot' });
  const sentry = snapshot.plugins.find(p => p.id === 'sentry-observability')!;
  assert.equal(sentry.category, 'dev-ops');
  assert.equal(metaFor(sentry.id)?.surface, 'detail-only');
  assert.match(metaFor(sentry.id)!.keywords!, /排障/);
  assert.deepEqual(ROLE_PRESETS.filter(p => p.plugins.includes(sentry.id)).map(p => p.id), ['frontend','backend-fullstack']);
  assert.equal(pluginIssue({ ...sentry, doctorStatus:'fail' })?.label, '依赖待配置');
  assert.equal(pluginIssue({ ...sentry, doctorStatus:'fail', status:'circuit_open' })?.label, '已隔离');
  assert.equal(pluginIssue({ ...sentry, status:'degraded' }), undefined);
  assert.equal(pluginIssue({ ...sentry, lastError: {
    code: 'PLUGIN_DOCTOR_FAILED', message: 'Missing configuration', incomplete: true,
  } })?.kind, 'doctor');
});

test('presets include only registered IDs and adopt newly available plugins', async () => {
  const { registeredPresetIds, ROLE_PRESETS } = await import('../modules/pluginCatalogMeta');
  const frontend = ROLE_PRESETS.find(preset => preset.id === 'frontend')!;
  const catalog = [{ id: 'ai-harness' }, { id: 'sentry-observability' }];
  assert.deepEqual(registeredPresetIds(frontend, catalog), ['ai-harness', 'sentry-observability']);
  assert.deepEqual(registeredPresetIds(frontend, [{ id: 'unrelated' }]), []);
  const expanded = [...catalog, { id: 'git-safety' }, { id: 'port-radar' }];
  assert.deepEqual(registeredPresetIds(frontend, expanded), ['port-radar', 'git-safety', 'ai-harness', 'sentry-observability']);
});

test('plugin name or ID selects navigation before disable, while an explicit disable remains available (#216)', async () => {
  const { pluginPaletteCommands } = await import('../modules/pluginPaletteCommands');
  const { snapshot } = await previewApi().request(root, { action: 'snapshot' });
  for (const [id, query, destination] of [
    ['sentry-observability', 'Sentry', 'detail:sentry-observability'],
    ['lanhu-design', '蓝湖原型', 'page:sources-lanhu'],
  ]) {
    const plugin = snapshot.plugins.find(item => item.id === id)!;
    const commands = pluginPaletteCommands([{ ...plugin, enabled: true, status: 'idle' }]);
    const firstMatch = (term: string) => commands.find(command =>
      (command.label + ' ' + command.keywords).toLowerCase().includes(term.toLowerCase()))?.id;
    for (const term of [query, id]) {
      assert.equal(firstMatch(term), destination);
      assert.equal(firstMatch('禁用 ' + term), 'disable:' + id);
    }
  }
});

test('manifest conflicts use both directions, exclude disabled peers and preserve IPC conflict reasons', async () => {
  const { conflictNotice } = await import('../modules/pluginMarketplace');
  const target = { id: 'target', enabled: false };
  const peer = { id: 'peer', enabled: true, conflictsWith: ['target'] };
  assert.match(conflictNotice(target, [target, peer])!, /target.*peer.*conflictsWith/);
  assert.equal(conflictNotice(target, [target, { ...peer, enabled: false }]), undefined);
  assert.match(conflictNotice({ ...target, conflictsWith: ['peer'] }, [{ ...peer, conflictsWith: [] }])!, /peer/);
  const attempts: object[] = [];
  const api = createPluginMarketplaceApi(async (name, args) => {
    assert.equal(name, 'plugin_enable');
    attempts.push(args);
    return {
      ok: false, code: 'PLUGIN_CONFLICT', message: 'Conflict', incomplete: true,
      conflicts: [{ target: 'target', enabled: 'peer', reason: 'conflictsWith' }],
    };
  });
  const enable = { action: 'set-enabled', pluginId: 'target', enabled: true } as const;
  await assert.rejects(api.request(root, enable), /PLUGIN_CONFLICT.*target.*peer.*conflictsWith/);
  await assert.rejects(api.request(root, { ...enable, switchConflicts: true }), /PLUGIN_CONFLICT/);
  assert.deepEqual(attempts, [{ projectRoot: root, id: 'target' }, { projectRoot: root, id: 'target', switchConflicts: true }]);
});

test('history only marks disabled plugins for rows owned by the current workspace', async t => {
  const api = previewApi();
  const pluginId = 'lanhu-design';
  await api.request('A', { action: 'set-enabled', pluginId, enabled: false });
  const requests = t.mock.method(api, 'request');
  for (const current of ['A', 'B', 'A', 'B']) {
    const { snapshot } = await api.request(current, { action: 'snapshot' });
    const plugins = new Map(snapshot.plugins.map(plugin => [plugin.id, plugin]));
    assert.equal(historyPluginDisabled({ project: 'A', pluginId }, current, plugins), current === 'A');
    assert.equal(historyPluginDisabled({ project: 'B', pluginId }, current, plugins), false);
    assert.equal(historyPluginDisabled({ project: '', pluginId }, current, plugins), false);
  }
  assert.deepEqual(requests.mock.calls.map(call => call.arguments[1].action), Array(4).fill('snapshot'));
});

for (const action of ['overwrite', 'append', 'cancel', 'escape']) {
  test('onboarding previews removals and scopes writes to the selected workspace · ' + action, async t => {
    const api = previewApi();
    const project = ref('A');
    const scope = effectScope();
    t.after(() => scope.stop());
    const requests = t.mock.method(api, 'request');
    const market = scope.run(() => usePluginMarketplace(() => project.value, api))!;
    await new Promise(resolve => setImmediate(resolve));
    let applied: Promise<boolean> | undefined;
    const flow = scope.run(() => useRoleOnboarding(() => project.value, () => !market.busy.value,
      async (preset, append) => { applied = market.applyPreset(preset, append); await applied; }))!;
    const choice = usePresetChoice(() => market.plugins.value, flow.select);
    flow.open.value = true;
    choice.choose(ROLE_PRESETS[1]);
    assert.deepEqual(choice.closing.value.map(p => p.id).sort(), ['ai-harness', 'graphify']);
    const writes = () => requests.mock.calls.map(call => call.arguments).filter(([, op]) => op.action === 'set-enabled');
    assert.deepEqual(writes(), []);
    if (action === 'cancel') choice.cancel();
    else if (action === 'escape') flow.dismiss();
    else choice.confirm(action === 'append');
    await applied;
    project.value = 'B';
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(writes().every(([root]) => root === 'A'));
    const changed = writes().map(([, op]) => op).filter(op => op.action === 'set-enabled');
    assert.deepEqual(changed.filter(op => !op.enabled).map(op => op.pluginId).sort(),
      action === 'overwrite' ? ['ai-harness', 'graphify'] : []);
    assert.deepEqual(changed.filter(op => op.enabled).map(op => op.pluginId).sort(),
      action === 'overwrite' || action === 'append' ? ['port-radar', 'web-electron-verify'] : []);
  });
}

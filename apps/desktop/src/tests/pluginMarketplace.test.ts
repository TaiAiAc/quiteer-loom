import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inputType, installChecks, pluginSurfaces, runtimeAction, workspacePageTabs } from '../modules/pluginMarketplace';
import { createPluginMarketplaceApi, type MarketplaceRequest, type MarketplaceSnapshot } from '../services/pluginMarketplaceApi';

const root = 'C:/fixtures/workspace-a';
const blank: MarketplaceSnapshot = { plugins: [], calls: [], stack: [], isolationProtected: true };

test('the catalog supports the L1, L2 and L3 interaction branches', async () => {
  const api = createPluginMarketplaceApi(null);
  const { snapshot } = await api.request(root, { action: 'snapshot' });
  const shellcheck = snapshot.plugins.find(plugin => plugin.id === 'shellcheck')!;
  const graphify = snapshot.plugins.find(plugin => plugin.id === 'graphify')!;
  const feishu = snapshot.plugins.find(plugin => plugin.id === 'feishu')!;
  assert.deepEqual([shellcheck, graphify, feishu].map(plugin => pluginSurfaces[plugin.uiSurface].actions),
    ['inline', 'details', 'workspace']);
  assert.match(installChecks(shellcheck)[0].installCommand!, /^winget install/);
  assert.equal((await api.request(root, { action: 'details', pluginId: graphify.id })).details?.configSchema.length, 3);
});

test('only enabled L3 plugins produce navigation entries, scoped to a workspace', async () => {
  const api = createPluginMarketplaceApi(null);
  const { snapshot } = await api.request(root, { action: 'snapshot' });
  assert.deepEqual(workspacePageTabs(snapshot.plugins), ['sources-feishu', 'sources-lanhu']);
  const disabled = await api.request(root, { action: 'set-enabled', pluginId: 'feishu', enabled: false });
  assert.deepEqual(workspacePageTabs(disabled.snapshot.plugins), ['sources-lanhu']);
  const another = await api.request('C:/fixtures/workspace-b', { action: 'snapshot' });
  assert.deepEqual(workspacePageTabs(another.snapshot.plugins), ['sources-feishu', 'sources-lanhu']);
  const enabled = await api.request(root, { action: 'set-enabled', pluginId: 'feishu', enabled: true });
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
  const api = createPluginMarketplaceApi(null);
  const pluginId = 'graphify';
  const entry = (snapshot: MarketplaceSnapshot) => snapshot.plugins.find(plugin => plugin.id === pluginId)!;
  const { snapshot } = await api.request(root, { action: 'snapshot' });
  assert.equal(entry(snapshot).status, 'circuit-open');
  assert.equal(runtimeAction(entry(snapshot))?.action, 'recover');
  await assert.rejects(api.request(root, { action: 'restart', pluginId }), /当前状态/);
  const recovered = await api.request(root, { action: 'recover', pluginId });
  assert.equal(entry(recovered.snapshot).status, 'idle');
  assert.equal(runtimeAction(entry(recovered.snapshot))?.action, 'restart');
  await assert.rejects(api.request(root, { action: 'recover', pluginId }), /当前状态/);
  const history = await api.request(root, { action: 'logs', pluginId });
  assert.match(history.logs![0].message, /熔断已解除/);
});

test('the missing-command fallback can reconnect and real failures stay visible', async () => {
  const requests: MarketplaceRequest[] = [];
  let available = false;
  const api = createPluginMarketplaceApi(async request => {
    requests.push(request);
    if (!available) throw 'Command plugin_marketplace not found';
    if (request.action !== 'snapshot') {
      return { ok: false, code: 'TEST_REJECTED', message: '权限不足', incomplete: true };
    }
    return { ok: true, version: 1, snapshot: blank };
  });
  assert.equal((await api.request(root, { action: 'snapshot' })).source, 'mock');
  assert.equal((await api.request(root, { action: 'set-enabled', pluginId: 'feishu', enabled: false })).source, 'mock');
  assert.deepEqual(requests, [{ version: 1, projectRoot: root, action: 'snapshot' }]);
  available = true;
  assert.equal((await api.request(root, { action: 'snapshot' })).source, 'ipc');
  await assert.rejects(api.request(root, { action: 'recover', pluginId: 'graphify' }), /权限不足/);
  available = false;
  await assert.rejects(api.request(root, { action: 'snapshot' }), /not found/);
});

test('transport failures and unusable responses never become demo data', async () => {
  const offline = createPluginMarketplaceApi(async () => { throw new Error('daemon disconnected'); });
  await assert.rejects(offline.request(root, { action: 'snapshot' }), /daemon disconnected/);
  const invalid = createPluginMarketplaceApi(async () => ({ ok: true, version: 1, snapshot: blank }));
  await assert.rejects(invalid.request(root, { action: 'logs', pluginId: 'graphify' }), /契约不匹配/);
});

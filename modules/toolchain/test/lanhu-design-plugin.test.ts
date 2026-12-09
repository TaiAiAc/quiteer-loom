import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { manageCatalog } from '../../plugins/lanhu-design/dist/catalog.mjs';
import { applyLanhuCredentials } from '../../plugins/lanhu-design/dist/adapter.mjs';
import { getLanhuCatalogState, LanhuRateLimit, readLanhuCachedPage, readLanhuSnapshot, saveLanhuCatalog } from '../src/tools/lanhu-policy.js';
import { PluginMarket } from '../src/plugins/market.js';
import { saveConfiguredSource } from '../src/tools/sources-registry.js';
import { ShadowWorkspace } from '../src/workspace/shadow-workspace.js';
import type { PluginRuntimeContext } from '@shadow/protocol';
import type { BrowserContext } from 'playwright-core';

const id = 'lanhu-design';
const address = 'https://lanhuapp.com/web/#/prototype?docId=test';
const page = { title: '首页', url: 'https://lanhuapp.com/home.html' };

function fixture(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-lanhu-plugin-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const project = path.join(root, 'host');
  fs.mkdirSync(project);
  t.mock.method(os, 'homedir', () => root);
  const workspace = new ShadowWorkspace(project, path.join(root, 'cache'));
  const projectDir = workspace.paths.rootDir;
  const market = new PluginMarket(workspace, path.join(root, 'config'));
  saveConfiguredSource(workspace, { alias: 'proto', label: '蓝湖原型', kind: 'lanhu', pluginId: 'quiteer-plugin-lanhu', url: address, releaseVersion: 'v1' });
  return { market, project, projectDir };
}

test('Lanhu doctor masks credentials and status/clear includes migrated snapshots and screenshots', async t => {
  const { market, project, projectDir } = fixture(t);
  const legacy = path.join(projectDir, 'lanhu-snapshots');
  fs.mkdirSync(path.join(legacy, 'shots'), { recursive: true });
  fs.writeFileSync(path.join(legacy, 'shots', 'old.png'), 'fixture screenshot');
  const key = createHash('sha256').update(address).digest('hex');
  fs.writeFileSync(path.join(legacy, key + '.json'), JSON.stringify({ at: 1, text: '旧版快照' }));
  const status = await market.command({ command: 'plugin_status' });
  assert.ok(status.ok && 'plugins' in status.result);
  const plugin = status.result.plugins.find(item => item.id === id);
  assert.ok(plugin && plugin.cacheBytes > 18);
  assert.equal(plugin.cachePath, path.join(projectDir, 'plugins', id));
  assert.equal(fs.existsSync(legacy), false);
  const neverFetch = async () => { throw new Error('unexpected network request'); };
  assert.match((await readLanhuSnapshot(projectDir, address, false, neverFetch)).compactText, /旧版快照/);

  const fresh = await market.runtime.doctor(id);
  assert.equal(fresh.status, 'warn');
  assert.deepEqual(fresh.checks.map(check => check.status), ['warn', 'pass', 'pass']);
  assert.equal(market.runtime.configSet(id, 'token', 'fixture-secret').values.token, '********');
  const malformed = await market.command({ command: 'plugin_doctor', id });
  assert.ok(!malformed.ok && malformed.code === 'PLUGIN_DOCTOR_FAILED' && malformed.incomplete);
  assert.doesNotMatch(JSON.stringify(malformed), /fixture-secret/);
  market.runtime.configSet(id, 'tokenCookieName', 'auth');
  assert.equal((await market.runtime.doctor(id)).status, 'pass');

  const cleared = await market.command({ command: 'plugin_cache_clear', id });
  assert.ok(cleared.ok && 'cacheBytes' in cleared.result && cleared.result.cacheBytes === 0);
  assert.equal(fs.existsSync(plugin.cachePath), false);
  assert.match((await readLanhuSnapshot(projectDir, address, false, neverFetch)).compactText, /尚无.*快照/);
  assert.deepEqual(fs.readdirSync(project), []);
});

test('configured cookies stay scoped to the registered HTTPS origin', async () => {
  const ctx: PluginRuntimeContext = {
    cachePath: '', signal: new AbortController().signal,
    config: { cookie: 'session=test; lang=zh', token: 'fixture-secret', tokenCookieName: 'auth' },
  };
  const calls: unknown[] = [];
  const browser = { addCookies: async (cookies: unknown) => { calls.push(cookies); } } as BrowserContext;
  await applyLanhuCredentials(browser, new URL(address), ctx);
  assert.deepEqual(calls[0], [
    { name: 'session', value: 'test', url: 'https://lanhuapp.com/', secure: true, httpOnly: true, sameSite: 'Lax' },
    { name: 'lang', value: 'zh', url: 'https://lanhuapp.com/', secure: true, httpOnly: true, sameSite: 'Lax' },
    { name: 'auth', value: 'fixture-secret', url: 'https://lanhuapp.com/', secure: true, httpOnly: true, sameSite: 'Lax' },
  ]);
  await assert.rejects(applyLanhuCredentials(browser, new URL('http://localhost/'), ctx), /HTTPS/);
  assert.equal(calls.length, 1);
});

test('retry-failed keeps its immediate queue response, protects screenshots and records runtime failures', async t => {
  const { market, projectDir } = fixture(t);
  market.prepareLanhuCache();
  saveLanhuCatalog(projectDir, address, [page], []);
  let mode: 'good' | 'blank' | 'limited' = 'good';
  let hits = 0;
  let finish!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  const run = (action: 'get' | 'refresh' | 'retry-failed') => manageCatalog(projectDir, address, {
    alias: 'proto', action, selectedUrls: [page.url],
  }, {
    run: (name, task) => market.runLanhu(name, 'cli', task),
    sync: async () => [page],
    fetch: async (_ctx, _targets, _started, onPage) => {
      hits++;
      if (mode === 'limited') throw new LanhuRateLimit(Date.now() + 3_600_000);
      if (hits === 3) await pending;
      const item = { ...page, body: mode === 'good' ? '页面正文' : '', screenshot: Buffer.from(mode) };
      onPage(item);
      return [item];
    },
  });

  await run('refresh');
  const original = readLanhuCachedPage(projectDir, address, page.url);
  assert.ok(original?.screenshotPath);
  assert.equal(fs.readFileSync(original.screenshotPath, 'utf8'), 'good');
  mode = 'blank';
  await assert.rejects(run('refresh'), /未提取到正文/);
  assert.deepEqual(readLanhuCachedPage(projectDir, address, page.url), original);
  assert.equal(fs.readFileSync(original.screenshotPath, 'utf8'), 'good');
  assert.equal(getLanhuCatalogState(projectDir, address).catalog?.failedPages?.length, 1);

  mode = 'limited';
  try {
    const retry = await run('retry-failed');
    assert.ok('queue' in retry && retry.queue?.running);
    assert.match((await run('get')).compactText, /正在队列拉取/);
    const clear = await market.command({ command: 'plugin_cache_clear', id });
    assert.ok(!clear.ok && clear.code === 'PLUGIN_BUSY');
  } finally {
    finish();
  }
  for (let n = 0; n < 100 && market.runtime.state(id).status === 'running'; n++) await delay(10);
  assert.equal(market.runtime.state(id).status, 'degraded');
  for (let n = 0; n < 3; n++) await assert.rejects(run('retry-failed'), /429/);
  assert.equal(hits, 3);
  assert.equal(market.runtime.state(id).consecutiveFailures, 1);
  assert.match(JSON.stringify(await market.runtime.doctor(id)), /可重试时间/);
  assert.ok(market.runtime.logs(id).some(entry => entry.code === 'PLUGIN_CALL_FAILED'));
  assert.deepEqual(readLanhuCachedPage(projectDir, address, page.url), original);
});

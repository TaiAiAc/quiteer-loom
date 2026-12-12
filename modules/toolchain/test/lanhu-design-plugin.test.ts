import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { manageCatalog } from '../src/tools/lanhu-catalog.js';
import { applyLanhuCredentials } from '../../plugins/lanhu-design/src/adapter.mjs';
import { getLanhuCatalogState, LanhuRateLimit, readLanhuCachedPage, readLanhuSnapshot, saveLanhuCatalog, searchLanhuCachedPages } from '../src/tools/lanhu-policy.js';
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
      if (hits === 3) await pending;
      if (mode === 'limited') throw new LanhuRateLimit(Date.now() + 3_600_000);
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

test('retry-failed without URLs retries all persisted failures after a failed single-page retry', async t => {
  const { market, project, projectDir } = fixture(t);
  market.prepareLanhuCache();
  const pages = [page, ...['B', 'C'].map(title => ({ title, url: `https://lanhuapp.com/${title}.html` }))];
  const selected = pages.map(item => item.url);
  const failed = selected.slice(1);
  saveLanhuCatalog(projectDir, address, pages, selected);
  const batches: string[][] = [];
  let recovered = false;
  let completion!: Promise<unknown>;
  const host: Parameters<typeof manageCatalog>[3] = {
    run: (name, task) => {
      const pending = market.runLanhu(name, 'cli', task);
      completion = pending;
      return pending;
    },
    sync: async () => pages,
    fetch: async (_ctx, targets, started) => {
      started();
      batches.push(targets.map(item => item.url));
      return targets.map(item => ({
        ...item,
        body: item.url === page.url || recovered ? `正文 ${batches.length}` : '',
      }));
    },
  };
  const run = (action: 'enqueue' | 'retry-failed' | 'get', selectedUrls?: string[]) =>
    manageCatalog(projectDir, address, { alias: 'proto', action, selectedUrls }, host);

  await run('enqueue', selected);
  await completion;
  const original = readLanhuCachedPage(projectDir, address, page.url);
  assert.equal(original?.body, '正文 1');
  const before = getLanhuCatalogState(projectDir, address).catalog;
  assert.deepEqual(before?.failedPages?.map(item => item.url), failed);

  await run('retry-failed', [failed[0]]);
  await assert.rejects(completion, /未提取到正文/);
  const afterSingle = await run('get');
  assert.ok('catalog' in afterSingle && 'queue' in afterSingle);
  assert.equal(afterSingle.queue?.total, 1);
  assert.deepEqual(afterSingle.queue?.failedPages?.map(item => item.url), [failed[0]]);
  assert.deepEqual(afterSingle.catalog?.failedPages?.map(item => item.url), failed);
  await run('retry-failed');
  await assert.rejects(completion, /未提取到正文/);
  recovered = true;
  await run('retry-failed');
  await completion;

  assert.deepEqual(batches, [selected, [failed[0]], failed, failed]);
  assert.match(afterSingle.compactText, /2 页待重试/);
  const after = getLanhuCatalogState(projectDir, address).catalog;
  assert.equal(after?.failedPages, undefined);
  assert.deepEqual(after?.selectedUrls, selected);
  assert.equal(after?.selectionRevision, before?.selectionRevision);
  assert.deepEqual(readLanhuCachedPage(projectDir, address, page.url), original);
  assert.deepEqual(fs.readdirSync(project), []);
});

test('catalog retries confirmed blank pages and protects valid text and screenshots on empty refresh', async t => {
  const { market, project, projectDir } = fixture(t);
  market.prepareLanhuCache();
  const blank = { title: '空白页', url: 'https://lanhuapp.com/blank.html' };
  const unknown = { title: '加载异常页', url: 'https://lanhuapp.com/unknown.html' };
  const selectedUrls = [page.url, blank.url, unknown.url];
  saveLanhuCatalog(projectDir, address, [page, blank, unknown], selectedUrls);
  let fresh = true;
  const originalImage = Buffer.from('original PNG fixture');
  const host: Parameters<typeof manageCatalog>[3] = {
    run: (action, task) => market.runLanhu(action, 'cli', task),
    sync: async () => [page, blank, unknown],
    fetch: async (_ctx, targets, _started, onPage) => {
      const captured = targets.map(target => {
        if (fresh && target.url === page.url) return { ...target, body: '有效正文', screenshot: originalImage };
        if (!fresh && target.url !== unknown.url) return { ...target, body: '', blank: true as const };
        return { ...target, body: '' };
      });
      if (!fresh) for (const item of captured) onPage(item);
      return captured;
    },
  };
  const run = (action: 'get' | 'refresh' | 'pull' | 'retry-failed' | 'page', urls = selectedUrls) =>
    manageCatalog(projectDir, address, { alias: 'proto', action, selectedUrls: urls, pageUrl: blank.url }, host);

  await run('refresh');
  const before = readLanhuCachedPage(projectDir, address, page.url);
  assert.ok(before?.screenshotPath);
  assert.equal(readLanhuCachedPage(projectDir, address, blank.url), null);
  assert.equal(readLanhuCachedPage(projectDir, address, unknown.url), null);
  assert.match((await run('get')).compactText, /已同步 1 \/ 3 页/);

  fresh = false;
  const response = await run('retry-failed');
  assert.ok('queue' in response);
  for (let n = 0; n < 100 && market.runtime.state(id).status === 'running'; n++) await delay(10);
  const { catalog, queue } = getLanhuCatalogState(projectDir, address);
  assert.equal(queue?.completed, 1);
  assert.deepEqual(catalog?.pages.find(item => item.url === blank.url), {
    ...blank, syncedAt: readLanhuCachedPage(projectDir, address, blank.url)?.at, charCount: 0, blank: true,
  });
  assert.deepEqual(catalog?.failedPages?.map(item => item.url), [unknown.url]);
  assert.match(searchLanhuCachedPages(projectDir, address, blank.title) ?? '', /已同步 2 页[\s\S]*已确认空白页（0 字）/);
  assert.match((await run('get')).compactText, /已同步 2 \/ 3 页/);
  const preview = await run('page');
  assert.ok('page' in preview && preview.page && preview.page.blank && preview.page.body === '');
  assert.equal(preview.compactText, '已确认空白页（0 字）');
  assert.match((await run('pull', [blank.url])).compactText, /已跳过|未.*拉取|已拉取并保存 0/);

  await assert.rejects(run('refresh', [page.url]), /已有快照已保留/);
  assert.deepEqual(readLanhuCachedPage(projectDir, address, page.url), before);
  assert.deepEqual(fs.readFileSync(before.screenshotPath), originalImage);
  assert.equal(readLanhuCachedPage(projectDir, address, unknown.url), null);
  assert.match(getLanhuCatalogState(projectDir, address).catalog?.failedPages?.find(item => item.url === page.url)?.reason ?? '', /保留上次有效正文和截图/);
  assert.deepEqual(fs.readdirSync(project), []);
});

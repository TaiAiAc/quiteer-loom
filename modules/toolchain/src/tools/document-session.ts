import type { PluginRuntimeContext } from '@shadow/protocol';
import { loadLanhuAdapter } from '../plugins/adapters.js';
import type { LanhuCatalogPage } from './lanhu-policy.js';
import type { LanhuPage } from './lanhu-reader.js';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import type { Browser, BrowserContext } from 'playwright-core';
import { atomicJson } from '../../runtime/operation-history.mjs';
import type { ShadowWorkspace } from '../workspace/shadow-workspace.js';
import { BrowserDocumentRequired, documentUrl, fetchStaticDocument, loginRequired, maxDocumentBytes, readDocument } from './document-reader.js';

import { hostedLanhu, lanhuOriginAllowed, readLanhu, readLanhuCatalog, readLanhuPagesBatch } from './lanhu-reader.js';
import { clearLanhuCooldown } from './lanhu-policy.js';

type State = Awaited<ReturnType<BrowserContext['storageState']>>;
interface Login { browser: Browser; context: BrowserContext }
const pending = new Map<string, Promise<Login>>();

function sessionFile(workspace: ShadowWorkspace, url: URL, prototype = false): string {
  const key = createHash('sha256').update(prototype ? 'lanhu:' + url.origin : url.origin).digest('hex');
  return path.join(workspace.paths.rootDir, 'document-sessions', key + '.json');
}

export async function launchDocumentBrowser(headless: boolean) {
  const { chromium } = await import('playwright-core');
  const bins = [
    process.env.QUITEER_BROWSER_PATH,
    chromium.executablePath(),
    '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  ];
  for (const dir of [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA]) {
    if (dir) bins.push(path.join(dir, 'Google/Chrome/Application/chrome.exe'), path.join(dir, 'Microsoft/Edge/Application/msedge.exe'));
  }
  const executablePath = bins.find(p => p && fs.existsSync(p));
  if (!executablePath) throw new Error('请安装 Chrome、Chromium 或 Edge，或设置 QUITEER_BROWSER_PATH 后重启守护进程。');
  return chromium.launch({ executablePath, headless, chromiumSandbox: true });
}

function originState(state: State, url: URL): State {
  return {
    cookies: state.cookies.filter(cookie => cookie.domain === url.hostname ||
      (cookie.domain.startsWith('.') && (url.hostname === cookie.domain.slice(1) || url.hostname.endsWith(cookie.domain)))).map(cookie => ({ ...cookie, domain: url.hostname })),
    origins: state.origins.filter(site => site.origin === url.origin),
  };
}

export function hasLanhuSession(workspace: ShadowWorkspace, address: string): boolean {
  return fs.existsSync(sessionFile(workspace, documentUrl(address), true));
}

async function withDocumentBrowser<T>(
  run: (browser: Browser) => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  signal?.throwIfAborted();
  const browser = await launchDocumentBrowser(true);
  const abort = () => { void browser.close().catch(() => {}); };
  signal?.addEventListener('abort', abort, { once: true });
  try {
    signal?.throwIfAborted();
    return await run(browser);
  } finally {
    signal?.removeEventListener('abort', abort);
    await browser.close();
  }
}

async function createReadContext(browser: Browser, url: URL, state?: State, plugin?: PluginRuntimeContext): Promise<BrowserContext> {
  const context = await browser.newContext({
    storageState: state, serviceWorkers: 'block', extraHTTPHeaders: { 'Cache-Control': 'no-cache' }, acceptDownloads: false,
  });
  if (plugin?.config.cookie || plugin?.config.token) {
    const { applyLanhuCredentials } = await loadLanhuAdapter();
    await applyLanhuCredentials(context, url, plugin);
  }
  return context;
}

async function readInBrowser(url: URL, query: string, state?: State, prototype = false, started?: () => void, plugin?: PluginRuntimeContext): Promise<string> {
  return withDocumentBrowser(async browser => {
    const context = await createReadContext(browser, url, state, plugin);
    if (prototype) return await readLanhu(context, url, query, started);
    // Direct downloads (including private YAML) may never produce a browser page.
    if (state?.cookies.length) {
      try {
        return await fetchStaticDocument(url, query, async target => {
          const cookies = await context.cookies(target.href);
          return cookies.map(cookie => cookie.name + '=' + cookie.value).join('; ');
        });
      } catch (error) {
        if (!(error instanceof BrowserDocumentRequired) && !(error instanceof Error && error.message === loginRequired)) throw error;
      }
    }
    await context.route('**/*', route => {
      const request = route.request();
      const address = new URL(request.url());
      const sameSite = address.origin === url.origin;
      // Do not send saved credentials to redirected sites, or submit forms on behalf of the reader.
      if (!['GET', 'HEAD'].includes(request.method()) || (!sameSite && (state || request.isNavigationRequest()))) return route.abort();
      return route.continue();
    });
    const page = await context.newPage();
    const res = await page.goto(url.href, { timeout: 15_000, waitUntil: 'domcontentloaded' }).catch(() => {
      throw new Error('文档导航失败，请检查链接、网络或重新登录此站点。');
    });
    if (!res || [401,403].includes(res.status()) || new URL(page.url()).origin !== url.origin) throw new Error(loginRequired);
    if (!res.ok()) throw new Error('文档读取失败 HTTP ' + res.status());
    const mime = res.headers()['content-type'] ?? '';
    if (Number(res.headers()['content-length']) > maxDocumentBytes) throw new Error('文档超过 4 MiB。');
    if (/json|ya?ml|text\/(plain|markdown)/i.test(mime)) return readDocument(await res.text(), mime, url, query);
    await page.waitForLoadState('networkidle', { timeout: 4500 }).catch(() => {});
    if (new URL(page.url()).origin !== url.origin) throw new Error(loginRequired);
    // Swagger UI exposes the fetched spec, including collapsed operations and schemas.
    const spec = await page.evaluate((limit) => {
      const ui = (window as unknown as { ui?: { specSelectors?: { specJson?: () => { toJS(): unknown } } } }).ui;
      const data = ui?.specSelectors?.specJson?.()?.toJS();
      const text = data && JSON.stringify(data);
      return typeof text === 'string' && text.length <= limit ? text : '';
    }, maxDocumentBytes);
    return readDocument(spec || await page.content(), spec ? 'application/json' : 'text/html', new URL(page.url()), query, Boolean(spec));
  }, plugin?.signal);
}

export async function readSourceDocument(workspace: ShadowWorkspace, address: string, query: string, prototype = false, started?: () => void, plugin?: PluginRuntimeContext): Promise<string> {
  const url = documentUrl(address);
  const file = sessionFile(workspace, url, prototype);
  if (fs.existsSync(file)) return readInBrowser(url, query, JSON.parse(fs.readFileSync(file, 'utf8')), prototype, started, plugin);
  if (prototype) return readInBrowser(url, query, undefined, true, started, plugin);
  try { return await fetchStaticDocument(url, query); }
  catch (error) {
    if (!(error instanceof BrowserDocumentRequired)) throw error;
    return readInBrowser(url, query);
  }
}

async function withLanhuBrowser<T>(
  workspace: ShadowWorkspace, address: string, plugin: PluginRuntimeContext,
  run: (context: BrowserContext, url: URL) => Promise<T>,
): Promise<T> {
  const url = documentUrl(address);
  const file = sessionFile(workspace, url, true);
  const state = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : undefined;
  return withDocumentBrowser(async browser => run(await createReadContext(browser, url, state, plugin), url), plugin.signal);
}

export function syncLanhuCatalogFromSource(workspace: ShadowWorkspace, address: string, plugin: PluginRuntimeContext): Promise<LanhuCatalogPage[]> {
  return withLanhuBrowser(workspace, address, plugin, readLanhuCatalog);
}

export function fetchLanhuPagesFromSource(
  workspace: ShadowWorkspace, address: string, targets: Array<{ title: string; url: string }>,
  plugin: PluginRuntimeContext, started: () => void, onPage: (page: LanhuPage) => void, shouldAbort: () => boolean,
) {
  return withLanhuBrowser(workspace, address, plugin, (context, url) =>
    readLanhuPagesBatch(context, url, targets, { started, onPage, shouldAbort, captureScreenshot: true }));
}

export type LoginAction = 'start' | 'finish' | 'forget' | 'status';
export async function documentSession(workspace: ShadowWorkspace, address: string, action: LoginAction, prototype = false): Promise<string> {
  const url = documentUrl(address);
  const file = sessionFile(workspace, url, prototype);
  if (action === 'status') return pending.has(file) ? '等待完成登录' : fs.existsSync(file) ? '已保存本机登录' : '未保存登录';
  if (action === 'forget') {
    const job = pending.get(file);
    if (job) await (await job).browser.close();
    fs.rmSync(file, { force: true });
    return '已清除此工作区的站点登录';
  }
  if (action === 'start') {
    if (!pending.has(file)) {
      const job = (async () => {
        const browser = await launchDocumentBrowser(false);
        const timer = setTimeout(() => void browser.close().catch(() => {}), 10 * 60_000);
        timer.unref();
        browser.once('disconnected', () => { clearTimeout(timer); pending.delete(file); });
        try {
          const context = await browser.newContext({ acceptDownloads: false });
          const page = await context.newPage();
          await page.goto(url.href, { waitUntil: 'commit', timeout: 20_000 });
          return { browser, context };
        } catch (error) { await browser.close(); throw error; }
      })();
      pending.set(file, job);
      try { await job; } catch (error) { pending.delete(file); throw error; }
    }
    return '等待完成登录';
  }
  if (action !== 'finish') throw new Error('未知登录操作');
  const job = pending.get(file);
  if (!job) throw new Error('登录窗口已关闭或已过期，请重新登录。');
  const { context, browser } = await job;
  const captured = await context.storageState();
  const state = prototype && hostedLanhu(url) ? {
    cookies: captured.cookies.filter(c => /(^|\.)lanhuapp\.com$/i.test(c.domain)),
    origins: captured.origins.filter(site => lanhuOriginAllowed(url, new URL(site.origin))),
  } : originState(captured, url);
  if (!state.cookies.length && !state.origins.length) throw new Error('未发现本站登录会话，请先完成登录。');
  if (!prototype) await readInBrowser(url, '', state);
  if (pending.get(file) !== job) throw new Error('登录已取消，请重新登录。');
  atomicJson(file, state);
  if (prototype) clearLanhuCooldown(url.href);
  await browser.close();
  return prototype ? '登录已保存；点击「同步目录」后选择要拉取的页面。' : '登录已保存，已成功试读文档';
}

export async function closeDocumentLogins(workspace: ShadowWorkspace): Promise<void> {
  const dir = path.join(workspace.paths.rootDir, 'document-sessions');
  await Promise.allSettled([...pending].filter(([file]) => path.dirname(file) === dir)
    .map(async ([, job]) => (await job).browser.close()));
}

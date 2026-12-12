import type { BrowserContext, Frame, Page, Request } from 'playwright-core';
import { LanhuAuthError, LanhuRateLimit, retryAfter } from './lanhu-policy.js';

// A self-hosted installation stays on its registered origin. The hosted player
// also loads its published Axure HTML from a separate Lanhu HTTPS origin.
export function hostedLanhu(url: URL): boolean {
  return url.protocol === 'https:' && !url.port && /(^|\.)lanhuapp\.com$/i.test(url.hostname);
}

export function lanhuOriginAllowed(source: URL, target: URL): boolean {
  return !target.username && !target.password && (source.origin === target.origin || (hostedLanhu(source) && hostedLanhu(target)));
}

function isLanhuOssHost(url: URL): boolean {
  return url.protocol === 'https:' && !url.port && /^lanhu-[a-z0-9-]+\.oss-[a-z0-9-]+\.aliyuncs\.com$/i.test(url.hostname);
}

export function isLanhuAssetRequest(source: URL, target: URL, method: string): boolean {
  const upper = method.toUpperCase();
  if (lanhuOriginAllowed(source, target)) {
    return ['GET', 'HEAD', 'OPTIONS'].includes(upper) ||
      (upper === 'POST' && /^\/api\/dayu\/design\/project\/permission$/i.test(target.pathname));
  }
  return hostedLanhu(source) && isLanhuOssHost(target) && ['GET', 'HEAD', 'OPTIONS'].includes(upper);
}

function isLanhuLoginUrl(url: URL): boolean {
  return /\/(?:sso|login|signin)(?:\/|$)/i.test(url.pathname) || /^sso\./i.test(url.hostname);
}

interface Entry { title: string; url: string; playerUrl?: string }
interface PrototypeFrame {
  title: string;
  body: string;
  denied: boolean;
  blankScript?: string | null;
  pages: Entry[];
}

type AxureWindow = Window & { loomScriptLoaded?: (script: HTMLScriptElement) => boolean };

async function readerPage(context: BrowserContext) {
  const page = await context.newPage();
  // A script element fires load even on SyntaxError. Observe both signals before
  // parsing starts, with fresh evidence for each document in a reused batch tab.
  await page.addInitScript(() => {
    if (location.hostname !== 'axure-file.lanhuapp.com') return;
    const loaded = new WeakSet<HTMLScriptElement>();
    let failed = false;
    document.addEventListener('load', event => {
      if (event.target instanceof HTMLScriptElement) loaded.add(event.target);
    }, true);
    window.addEventListener('error', (event: Event) => {
      if (event instanceof ErrorEvent || event.target instanceof HTMLScriptElement) failed = true;
    }, true);
    window.addEventListener('unhandledrejection', () => { failed = true; });
    (window as AxureWindow).loomScriptLoaded = script => loaded.has(script) && !failed;
  });
  return page;
}

async function inspect(frame: Frame, contentFrame: boolean): Promise<PrototypeFrame> {
  return frame.evaluate((contentFrame) => {
    const bodyText = document.body?.innerText.trim().slice(0, 600) ?? '';
    const isLoginUrl = /\/(?:sso|login|signin)(?:\/|$)/i.test(location.pathname) || /^sso\./i.test(location.hostname);
    const base = document.querySelector<HTMLElement>('#base');
    const axureBody = base?.querySelector('.ax_default, [data-label], [id^=u], [class*="ax_"]') ? base : null;
    const explicitDenied = /^(?:请先登录|请登录后|无权访问|没有访问权限|分享已失效|分享已过期|请输入访问密码|请完成验证|请输入验证码|安全验证|人机验证)/.test(bodyText);
    const topLoginPrompt = /^(?:登录蓝湖|扫码登录|账号密码登录)/.test(bodyText) ||
      Array.from(document.querySelectorAll<HTMLElement>('input[type=password]')).some(el => el.checkVisibility({ visibilityProperty: true }));
    const denied = isLoginUrl || (!axureBody && (contentFrame ? explicitDenied : (explicitDenied || topLoginPrompt)));
    let visited = 0;
    const pages: {title: string; url: string}[] = [];
    type Node = { pageName?: string; name?: string; url?: string; children?: Node[] };
    const axure = (window as { $axure?: { document?: { sitemap?: { rootNodes?: Node[] } } } }).$axure;
    const top = axure?.document?.sitemap?.rootNodes;
    const stack = (Array.isArray(top) ? top : []).slice(0, 250).reverse()
      .map(node => ({node, parent: '', depth: 0}));
    while (stack.length && visited++ < 1000 && pages.length < 250) {
      const {node, parent, depth} = stack.pop()!;
      if (!node) continue;
      const name = node.pageName || node.name || '';
      const title = [parent, name].filter(Boolean).join(' / ').slice(0, 400);
      if (name && typeof node.url === 'string') pages.push({title, url: node.url});
      if (depth < 16 && Array.isArray(node.children)) {
        for (const child of node.children.slice(0, 250).reverse()) stack.push({node: child, parent: title, depth: depth + 1});
      }
    }
    for (const a of document.querySelectorAll<HTMLAnchorElement>('#sitemapTree a[href], #sitemap a[href], a.sitemapPageLink[href]')) {
      if (pages.length >= 250) break;
      const title = a.innerText.trim();
      if (title) pages.push({title, url: a.href});
    }
    if (location.hostname === 'axure-file.lanhuapp.com' && axureBody && document.body
      && getComputedStyle(document.body).display === 'none') {
      // Published Axure pages keep body hidden until the outer player unhides it.
      document.body.style.display = 'block';
      document.body.style.opacity = '1';
    }
    // A toolbar or document title is not evidence of prototype contents.
    const main = document.querySelector<HTMLElement>('main,article,[role="main"]');
    const semantic = main?.querySelector('h1,h2') && main.querySelector('p,li,td,dd') ? main : null;
    const root = axureBody ?? (contentFrame ? semantic : null);
    const heading = root?.querySelector<HTMLElement>('h1,h2');
    let body = root?.checkVisibility({ visibilityProperty: true }) ? root.innerText.trim() : '';
    if (!body && contentFrame && document.body?.checkVisibility({ visibilityProperty: true })) {
      const fallback = document.body.innerText.trim();
      if (fallback.length >= 10 && !/^(?:分享|返回项目|全屏|缩放|适应屏幕|自适应|100%|\s|·)+$/.test(fallback)) {
        body = fallback;
      }
    }
    body = body.replace(/\r\n/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n[ \t]+/g, '\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, 24000);
    // A published Axure page has a page-data marker even when its canvas has no widgets.
    // The outer player and an unfinished or non-empty canvas provide no such evidence.
    let blankScript: string | null | undefined;
    if (contentFrame && location.protocol === 'https:' && location.hostname === 'axure-file.lanhuapp.com'
      && document.readyState === 'complete' && !bodyText && base && !base.childElementCount && !base.textContent?.trim()
      && Array.from(document.body.children).every(element => element === base || element.tagName === 'SCRIPT')) {
      for (const script of document.head.querySelectorAll<HTMLScriptElement>('script[src], script[data-src]')) {
        const value = script.getAttribute('src') || script.dataset.src;
        if (!value) continue;
        try {
          const url = new URL(value, location.href);
          if (url.origin === location.origin && url.pathname.endsWith('/data.js')) {
            blankScript = (window as AxureWindow).loomScriptLoaded?.(script) ? url.href : null;
            break;
          }
        } catch { /* Non-navigable placeholders are not page data. */ }
      }
    }
    return {title: heading?.innerText.trim() || document.title, body, pages, denied, blankScript};
  }, contentFrame);
}

function safePage(url: string, base: string, source: URL): URL | undefined {
  try {
    const target = new URL(url, base);
    if (lanhuOriginAllowed(source, target) && /^https?:$/.test(target.protocol)) return target;
  } catch { /* A player can expose non-navigable placeholders. */ }
}

function buildLanhuPlayerUrl(source: URL, pageId: unknown): string | undefined {
  if (typeof pageId !== 'string' || !/^[\w-]+$/.test(pageId)) return undefined;
  const hash = source.hash || '';
  const qIndex = hash.indexOf('?');
  if (qIndex < 0) return undefined;
  const hashPath = hash.slice(0, qIndex);
  const params = new URLSearchParams(hash.slice(qIndex + 1));
  if (!params.has('pageId') && !params.has('docId') && !params.has('pid')) return undefined;
  params.set('pageId', pageId);
  return `${source.origin}${source.pathname}${source.search}${hashPath}?${params.toString()}`;
}

export function extractLanhuManifestPages(manifest: unknown, source: URL): Entry[] {
  if (!manifest || typeof manifest !== 'object') return [];
  const record = manifest as {
    sitemap?: { rootNodes?: unknown };
    pages?: Record<string, { id?: unknown; pageId?: unknown; html?: { sign_md5?: unknown } }>;
  };
  const top = record.sitemap?.rootNodes;
  if (!Array.isArray(top)) return [];
  const pageMap = record.pages && typeof record.pages === 'object' ? record.pages : {};
  type ManifestNode = { id?: unknown; pageId?: unknown; pageName?: unknown; name?: unknown; url?: unknown; children?: unknown };
  const stack = top.slice(0, 500).reverse().map(node => ({ node: node as ManifestNode, parent: '', depth: 0 }));
  const result: Entry[] = [];
  const seen = new Set<string>();
  let visited = 0;
  while (stack.length && visited++ < 2000 && result.length < 500) {
    const { node, parent, depth } = stack.pop()!;
    if (!node || typeof node !== 'object') continue;
    const name = typeof node.pageName === 'string' ? node.pageName : typeof node.name === 'string' ? node.name : '';
    const title = [parent, name].filter(Boolean).join(' / ').slice(0, 400);
    if (name && typeof node.url === 'string' && node.url) {
      const pageEntry = pageMap[node.url];
      const signMd5 = pageEntry?.html?.sign_md5;
      const rawUrl = typeof signMd5 === 'string' && signMd5
        ? `https://axure-file.lanhuapp.com/${signMd5.replace(/^\/+/, '')}`
        : node.url;
      const target = safePage(rawUrl, source.href, source);
      if (target && !seen.has(target.href)) {
        seen.add(target.href);
        const playerUrl = buildLanhuPlayerUrl(source, node.id ?? node.pageId ?? pageEntry?.id ?? pageEntry?.pageId);
        result.push({ title, url: target.href, ...(playerUrl ? { playerUrl } : {}) });
      }
    }
    if (depth < 16 && Array.isArray(node.children)) {
      for (const child of node.children.slice(0, 500).reverse()) {
        stack.push({ node: child as ManifestNode, parent: title, depth: depth + 1 });
      }
    }
  }
  return result;
}

async function navigate(page: Page, target: URL, source: URL) {
  const response = await page.goto(target.href, { waitUntil: 'domcontentloaded', timeout: 15_000 });
  const finalUrl = new URL(page.url());
  if (!lanhuOriginAllowed(source, finalUrl)) throw new Error('原型跳转到其他站点，请在工作区登录或登记最终原型链接。');
  if (response?.status() === 429) throw new LanhuRateLimit(retryAfter(response.headers()['retry-after']));
  if (isLanhuLoginUrl(finalUrl) || !response || [401, 403].includes(response.status())) {
    throw new LanhuAuthError('蓝湖需要登录，会话尚未建立或已过期，请在桌面端「资料源 → 蓝湖原型 → 试读 / 登录」中点击「登录此站点」完成后重试。');
  }
  if (!response.ok()) throw new Error('原型访问失败，HTTP ' + response.status());
}

async function inspectPlayer(
  page: Page,
  source: URL,
  directoryOnly: boolean,
  hasManifestPages: () => boolean = () => false,
  timeoutMs = 20_000,
  requireDirectory = false,
) {
  const end = performance.now() + timeoutMs;
  let pages: Entry[] = [];
  let previousBlankScript: string | null | undefined;
  do {
    let blankScript: string | null | undefined;
    const byUrl = new Map<string, Entry>();
    const bodies: (Entry & {body: string})[] = [];
    for (const frame of page.frames().slice(0, 48)) {
      const url = safePage(frame.url(), source.href, source);
      if (!url) continue;
      let data: PrototypeFrame;
      try {
        let contentFrame = url.hostname === 'axure-file.lanhuapp.com';
        if (frame.parentFrame()) {
          const owner = await frame.frameElement();
          try {
            if (!await owner.isVisible()) continue;
            contentFrame ||= await owner.evaluate(el => el instanceof Element && /axure|prototype|mainframe/i.test(
              [el.id, el.getAttribute('name'), el.getAttribute('title')].join(' ')));
            if (!contentFrame) {
              const box = await owner.boundingBox();
              if (box && box.width >= 240 && box.height >= 160) contentFrame = true;
            }
          } finally { await owner.dispose(); }
        }
        data = await inspect(frame, contentFrame);
      }
      catch (error) {
        if (frame.isDetached() || /execution context was destroyed/i.test(String(error))) continue;
        throw error;
      }
      if (data.denied) {
        throw new LanhuAuthError('原型要求登录或人工验证，或当前分享不可访问，请在桌面端「试读 / 登录」中重新登录并确认权限。');
      }
      if (frame === page.mainFrame()) blankScript = data.blankScript;
      for (const entry of data.pages) {
        const target = safePage(entry.url, frame.url(), source);
        if (target && !byUrl.has(target.href)) byUrl.set(target.href, { title: entry.title, url: target.href });
      }
      if (data.body) bodies.push({title: data.title, body: data.body, url: frame.url()});
    }
    pages = [...byUrl.values()];
    if ((!requireDirectory && bodies.length) || (directoryOnly && (pages.length || hasManifestPages()))) return { pages, bodies, blankScript: undefined };
    if (!directoryOnly && blankScript !== undefined && blankScript === previousBlankScript) return { pages, bodies, blankScript };
    previousBlankScript = blankScript;
    await new Promise(resolve => setTimeout(resolve, 200));
  } while (performance.now() < end);
  return { pages, bodies: [], blankScript: undefined };
}

const HEAVY_RESOURCE_TYPES = new Set(['image', 'media', 'font']);
const SCREENSHOT_BLOCKED_TYPES = new Set(['media']);

async function withLanhuSession<T>(
  context: BrowserContext,
  source: URL,
  run: (ctx: {
    failedDocuments: Map<string, number>;
    failedPageScripts: Set<string>;
    manifestPages: Entry[];
    manifestTasks: Promise<void>[];
    getBackoff: () => LanhuRateLimit | undefined;
  }) => Promise<T>,
  blockedTypes?: ReadonlySet<string>,
): Promise<T> {
  let backoff: LanhuRateLimit | undefined;
  await context.route('**/*', async route => {
    const request = route.request();
    const rawUrl = request.url();
    if (rawUrl.startsWith('data:') || rawUrl.startsWith('blob:')) return route.continue();
    if (blockedTypes?.has(request.resourceType())) return route.abort();
    let target: URL;
    try { target = new URL(rawUrl); } catch { return route.abort(); }
    if (backoff || !isLanhuAssetRequest(source, target, request.method())) return route.abort();
    return route.continue();
  });
  const failedDocuments = new Map<string, number>();
  const failedPageScripts = new Set<string>();
  const scriptResult = (request: Request, failed: boolean) => {
    if (request.resourceType() !== 'script') return;
    for (let hop: Request | null = request; hop; hop = hop.redirectedFrom()) {
      if (failed) failedPageScripts.add(hop.url());
      else failedPageScripts.delete(hop.url());
    }
  };
  context.on('requestfailed', request => scriptResult(request, true));
  const manifestPages: Entry[] = [];
  const manifestTasks: Promise<void>[] = [];
  context.on('response', response => {
    let target: URL;
    try { target = new URL(response.url()); } catch { return; }
    if (response.status() === 429 && lanhuOriginAllowed(source, target)) {
      backoff = new LanhuRateLimit(Math.max(backoff?.until ?? 0, retryAfter(response.headers()['retry-after'])));
    }
    scriptResult(response.request(), response.status() >= 400 || /^(?:text\/html|application\/xhtml\+xml)\b/i.test(response.headers()['content-type'] ?? ''));
    if (response.request().resourceType() === 'document' && response.status() >= 400) {
      failedDocuments.set(response.url().split('#')[0], response.status());
    }
    if (response.ok() && /\.json$/i.test(target.pathname) && (isLanhuOssHost(target) || lanhuOriginAllowed(source, target))) {
      manifestTasks.push(
        response.json()
          .then(data => {
            for (const entry of extractLanhuManifestPages(data, source)) {
              if (!manifestPages.some(existing => existing.url === entry.url)) manifestPages.push(entry);
            }
          })
          .catch(() => { /* Ignore non-manifest JSON responses. */ }),
      );
    }
  });
  try {
    const result = await run({ failedDocuments, failedPageScripts, manifestPages, manifestTasks, getBackoff: () => backoff });
    if (backoff) throw backoff;
    return result;
  } catch (error) {
    throw backoff ?? error;
  }
}

export async function readLanhu(context: BrowserContext, source: URL, query: string, started?: () => void): Promise<string> {
  return withLanhuSession(context, source, async ({ failedDocuments, failedPageScripts, manifestPages, manifestTasks }) =>
    readPages(context, source, query, failedDocuments, failedPageScripts, manifestPages, manifestTasks, started));
}

export async function readLanhuCatalog(context: BrowserContext, source: URL): Promise<Entry[]> {
  return withLanhuSession(context, source, async ({ failedDocuments, manifestPages, manifestTasks }) => {
    const page = await readerPage(context);
    page.setDefaultTimeout(15_000);
    await navigate(page, source, source);
    const initial = await inspectPlayer(page, source, true, () => manifestPages.length > 0, 20_000, true);
    await Promise.allSettled(manifestTasks);
    const merged: Entry[] = [...initial.pages];
    for (const entry of manifestPages) {
      const existing = merged.find(item => item.url === entry.url);
      if (!existing) merged.push(entry);
      else if (entry.playerUrl && !existing.playerUrl) existing.playerUrl = entry.playerUrl;
    }
    if (!merged.length && [...failedDocuments.values()].some(status => status === 401 || status === 403)) {
      throw new LanhuAuthError('蓝湖需要登录，会话尚未建立或已过期，请在桌面端「试读 / 登录」中重新登录并确认权限。');
    }
    if (!merged.length) {
      const currentUrl = safePage(page.url(), source.href, source);
      if (currentUrl && isLanhuLoginUrl(currentUrl)) {
        throw new LanhuAuthError('蓝湖需要登录，会话尚未建立或已过期，请在桌面端「试读 / 登录」中点击「登录此站点」完成后重试。');
      }
      throw new Error('未在当前蓝湖链接中找到可解析的页面目录。请确认已打开包含左侧目录树的原型链接。');
    }
    return merged;
  });
}

export interface LanhuPage {
  title: string;
  url: string;
  body: string;
  blank?: true;
  screenshot?: Buffer;
}

export interface LanhuBatchOptions {
  captureScreenshot?: boolean;
  started?: () => void;
  onPage?: (page: LanhuPage) => void;
  shouldAbort?: () => boolean;
  delayRangeMs?: [number, number];
}

export async function readLanhuPagesBatch(
  context: BrowserContext,
  source: URL,
  targets: Entry[],
  optionsOrStarted?: LanhuBatchOptions | (() => void),
): Promise<LanhuPage[]> {
  const options: LanhuBatchOptions = typeof optionsOrStarted === 'function' ? { started: optionsOrStarted } : (optionsOrStarted ?? {});
  const [minDelay, maxDelay] = options.delayRangeMs ?? [1200, 2200];
  return withLanhuSession(context, source, async ({ failedDocuments, failedPageScripts, getBackoff }) => {
    const page = await readerPage(context);
    page.setDefaultTimeout(15_000);
    options.started?.();
    const results: LanhuPage[] = [];
    for (let i = 0; i < targets.length; i++) {
      if (getBackoff() || options.shouldAbort?.()) break;
      const entry = targets[i];
      const target = safePage(entry.url, source.href, source);
      if (!target) continue;
      await navigate(page, target, source);
      const { bodies, blankScript } = await inspectPlayer(page, source, false);
      if (bodies.some(b => failedDocuments.has(b.url.split('#')[0])) ||
          (!bodies.length && [...failedDocuments.values()].some(status => status === 401 || status === 403))) {
        throw new LanhuAuthError('原型页面访问被拒绝，请检查分享权限并重新登录。');
      }
      const body = bodies.map(b => b.body).filter(Boolean).join('\n\n').slice(0, 24000);
      if (getBackoff()) throw getBackoff();
      const item: LanhuPage = {
        title: entry.title, url: target.href, body,
        ...(blankScript && !failedPageScripts.has(blankScript) && { blank: true }),
      };
      const screenshot = options.captureScreenshot && body.trim()
        ? await page.screenshot({ timeout: 5_000 })
        : undefined;
      if (getBackoff()) throw getBackoff();
      if (screenshot && !options.onPage) results.push({ ...item, screenshot });
      else results.push(item);
      options.onPage?.({ ...item, screenshot });
      if (i + 1 < targets.length && !getBackoff() && !options.shouldAbort?.()) {
        const span = Math.max(0, maxDelay - minDelay);
        const jitterDelay = minDelay + Math.floor(Math.random() * (span + 1));
        const burstPause = (i + 1) % 8 === 0 && maxDelay > 0 ? 3000 : 0;
        const batchPause = (i + 1) % 30 === 0 && maxDelay > 0 ? 8000 : 0;
        const waitMs = jitterDelay + burstPause + batchPause;
        if (waitMs > 0) await new Promise(resolve => setTimeout(resolve, waitMs));
      }
    }
    return results;
  }, options.captureScreenshot ? SCREENSHOT_BLOCKED_TYPES : HEAVY_RESOURCE_TYPES);
}

function stripUrlQuery(rawUrl: string): string {
  return rawUrl.split('#')[0].split('?')[0];
}

async function readPages(
  context: BrowserContext,
  source: URL,
  query: string,
  failedDocuments: Map<string, number>,
  failedPageScripts: Set<string>,
  manifestPages: Entry[],
  manifestTasks: Promise<void>[],
  started?: () => void,
) {
  const page = await readerPage(context);
  page.setDefaultTimeout(15_000);
  started?.();
  await navigate(page, source, source);
  const directoryOnly = /目录|页面列表|有哪些页|哪些页面|list pages|sitemap/i.test(query);
  const initial = await inspectPlayer(page, source, directoryOnly, () => manifestPages.length > 0);
  await Promise.allSettled(manifestTasks);
  for (const entry of manifestPages) {
    if (!initial.pages.some(existing => existing.url === entry.url)) initial.pages.push(entry);
  }
  if (initial.bodies.some(b => failedDocuments.has(b.url.split('#')[0]))) throw new Error('原型页面读取失败，请检查分享权限。');
  if (directoryOnly && !initial.pages.length && initial.bodies.length) {
    return ['未取得完整页面目录，当前可见页面', ...initial.bodies.map(b => b.title), source.href].join('\n');
  }
  const catalog = initial.pages.map(p => '- ' + p.title).join('\n');
  if (directoryOnly && catalog) return ['原型页面目录', source.href, catalog].join('\n');
  const named = initial.pages.filter(p => {
    const leaf = p.title.split(' / ').at(-1);
    return leaf && query.toLowerCase().includes(leaf.toLowerCase());
  });
  const qualified = named.filter(p => p.title.includes(' / ') && query.includes(p.title));
  const matches = qualified.length ? qualified : named;
  if (matches.length > 1) throw new Error('问题匹配多个原型页面，请指定目录路径：' + matches.map(p => p.title).join('、'));
  const selected = matches[0];
  let { bodies, blankScript } = initial;
  if (selected && !bodies.some(item => stripUrlQuery(item.url) === stripUrlQuery(selected.url))) {
    // A second page forces navigation even for same-document hash routes.
    const detail = await readerPage(context);
    await navigate(detail, new URL(selected.url), source);
    ({ bodies, blankScript } = await inspectPlayer(detail, source, false));
  }
  if (selected && bodies.some(b => stripUrlQuery(b.url) === stripUrlQuery(selected.url))) {
    bodies = bodies.filter(b => stripUrlQuery(b.url) === stripUrlQuery(selected.url));
  }
  if (bodies.some(b => failedDocuments.has(b.url.split('#')[0])) ||
      (!bodies.length && [...failedDocuments.values()].some(status => status === 401 || status === 403))) {
    throw new LanhuAuthError('原型页面访问被拒绝，请检查分享权限并重新登录。');
  }
  const citation = selected && !new URL(selected.url).search ? selected.url : source.href;
  if (!bodies.length) {
    if (blankScript !== undefined && !directoryOnly) {
      if (!blankScript || failedPageScripts.has(blankScript)) throw new Error('蓝湖 Axure 页面数据加载失败，无法确认空白页。');
      return ['蓝湖原型 · 已确认空白页（0 字）', selected?.title, citation].filter(Boolean).join('\n');
    }
    const currentUrl = safePage(page.url(), source.href, source);
    if (currentUrl && isLanhuLoginUrl(currentUrl)) {
      throw new LanhuAuthError('蓝湖需要登录，会话尚未建立或已过期，请在桌面端「资料源 → 蓝湖原型 → 试读 / 登录」中点击「登录此站点」完成后重试。');
    }
    if (catalog) throw new Error('已取得原型目录，请指定要读取的页面：\n' + catalog);
    const childFrames = page.frames().filter(frame => frame !== page.mainFrame()).length;
    throw new Error(`未取得可验证的原型正文（当前路径：${new URL(page.url()).pathname}，子框架：${childFrames}）。请确认分享权限、打开具体 Axure 原型页并登记链接；图片或播放器工具栏不能作为正文。`);
  }
  const content = bodies.map(b => [selected?.title ?? b.title, b.body].join('\n')).join('\n\n');
  return ['蓝湖原型 · 当前可见正文', citation, content.slice(0, 24000),
    catalog ? '可用页面\n' + catalog : '范围：当前可见页面，未取得完整页面目录。',
    content.length > 24000 ? '正文已截取，可按具体页面重新提问。' : ''].filter(Boolean).join('\n\n');
}

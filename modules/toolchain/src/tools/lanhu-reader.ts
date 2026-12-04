import type { BrowserContext, Frame, Page } from 'playwright-core';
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

interface Entry { title: string; url: string }
interface PrototypeFrame {
  title: string;
  body: string;
  denied: boolean;
  pages: Entry[];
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
    // A toolbar or document title is not evidence of prototype contents.
    const main = document.querySelector<HTMLElement>('main,article,[role="main"]');
    const semantic = main?.querySelector('h1,h2') && main.querySelector('p,li,td,dd') ? main : null;
    const root = axureBody ?? (contentFrame ? semantic : null);
    const heading = root?.querySelector<HTMLElement>('h1,h2');
    let body = root?.checkVisibility({ visibilityProperty: true }) ? root.innerText.trim().slice(0, 24000) : '';
    if (!body && contentFrame && document.body?.checkVisibility({ visibilityProperty: true })) {
      const fallback = document.body.innerText.trim();
      if (fallback.length >= 10 && !/^(?:分享|返回项目|全屏|缩放|适应屏幕|自适应|100%|\s|·)+$/.test(fallback)) {
        body = fallback.slice(0, 24000);
      }
    }
    return {title: heading?.innerText.trim() || document.title, body, pages, denied};
  }, contentFrame);
}

function safePage(url: string, base: string, source: URL): URL | undefined {
  try {
    const target = new URL(url, base);
    if (lanhuOriginAllowed(source, target) && /^https?:$/.test(target.protocol)) return target;
  } catch { /* A player can expose non-navigable placeholders. */ }
}

export function extractLanhuManifestPages(manifest: unknown, source: URL): Entry[] {
  if (!manifest || typeof manifest !== 'object') return [];
  const record = manifest as {
    sitemap?: { rootNodes?: unknown };
    pages?: Record<string, { html?: { sign_md5?: unknown } }>;
  };
  const top = record.sitemap?.rootNodes;
  if (!Array.isArray(top)) return [];
  const pageMap = record.pages && typeof record.pages === 'object' ? record.pages : {};
  type ManifestNode = { pageName?: unknown; name?: unknown; url?: unknown; children?: unknown };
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
      const signMd5 = pageMap[node.url]?.html?.sign_md5;
      const rawUrl = typeof signMd5 === 'string' && signMd5
        ? `https://axure-file.lanhuapp.com/${signMd5.replace(/^\/+/, '')}`
        : node.url;
      const target = safePage(rawUrl, source.href, source);
      if (target && !seen.has(target.href)) {
        seen.add(target.href);
        result.push({ title, url: target.href });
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
    throw new LanhuAuthError('蓝湖会话未登录或已过期，请在桌面端「资料源 → 蓝湖原型 → 试读 / 登录」中点击「登录此站点」完成后重试。');
  }
  if (!response.ok()) throw new Error('原型访问失败，HTTP ' + response.status());
}

async function inspectPlayer(
  page: Page,
  source: URL,
  directoryOnly: boolean,
  hasManifestPages: () => boolean = () => false,
  timeoutMs = 20_000,
) {
  const end = performance.now() + timeoutMs;
  let pages: Entry[] = [];
  do {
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
      for (const entry of data.pages) {
        const target = safePage(entry.url, frame.url(), source);
        if (target && !byUrl.has(target.href)) byUrl.set(target.href, { title: entry.title, url: target.href });
      }
      if (data.body) bodies.push({title: data.title, body: data.body, url: frame.url()});
    }
    pages = [...byUrl.values()];
    if (bodies.length || (directoryOnly && (pages.length || hasManifestPages()))) return { pages, bodies };
    await new Promise(resolve => setTimeout(resolve, 200));
  } while (performance.now() < end);
  return { pages, bodies: [] };
}

export async function readLanhu(context: BrowserContext, source: URL, query: string, started?: () => void): Promise<string> {
  let backoff: LanhuRateLimit | undefined;
  await context.route('**/*', async route => {
    const request = route.request();
    const rawUrl = request.url();
    if (rawUrl.startsWith('data:') || rawUrl.startsWith('blob:')) return route.continue();
    let target: URL;
    try { target = new URL(rawUrl); } catch { return route.abort(); }
    if (backoff || !isLanhuAssetRequest(source, target, request.method())) return route.abort();
    return route.continue();
  });
  const failedDocuments = new Map<string, number>();
  const manifestPages: Entry[] = [];
  const manifestTasks: Promise<void>[] = [];
  context.on('response', response => {
    let target: URL;
    try { target = new URL(response.url()); } catch { return; }
    if (response.status() === 429 && lanhuOriginAllowed(source, target)) {
      backoff = new LanhuRateLimit(Math.max(backoff?.until ?? 0, retryAfter(response.headers()['retry-after'])));
    }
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
  try { return await readPages(context, source, query, failedDocuments, manifestPages, manifestTasks, started); }
  finally { if (backoff) throw backoff; }
}

function stripUrlQuery(rawUrl: string): string {
  return rawUrl.split('#')[0].split('?')[0];
}

async function readPages(
  context: BrowserContext,
  source: URL,
  query: string,
  failedDocuments: Map<string, number>,
  manifestPages: Entry[],
  manifestTasks: Promise<void>[],
  started?: () => void,
) {
  const page = await context.newPage();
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
  let bodies = initial.bodies;
  if (selected && !bodies.some(item => stripUrlQuery(item.url) === stripUrlQuery(selected.url))) {
    // A second page forces navigation even for same-document hash routes.
    const detail = await context.newPage();
    await navigate(detail, new URL(selected.url), source);
    bodies = (await inspectPlayer(detail, source, false)).bodies;
  }
  if (selected && bodies.some(b => stripUrlQuery(b.url) === stripUrlQuery(selected.url))) {
    bodies = bodies.filter(b => stripUrlQuery(b.url) === stripUrlQuery(selected.url));
  }
  if (bodies.some(b => failedDocuments.has(b.url.split('#')[0])) ||
      (!bodies.length && [...failedDocuments.values()].some(status => status === 401 || status === 403))) {
    throw new LanhuAuthError('原型页面访问被拒绝，请检查分享权限并重新登录。');
  }
  if (!bodies.length) {
    const currentUrl = safePage(page.url(), source.href, source);
    if (currentUrl && isLanhuLoginUrl(currentUrl)) {
      throw new LanhuAuthError('蓝湖会话未登录或已过期，请在桌面端「资料源 → 蓝湖原型 → 试读 / 登录」中点击「登录此站点」完成后重试。');
    }
    if (catalog) throw new Error('已取得原型目录，请指定要读取的页面：\n' + catalog);
    const childFrames = page.frames().filter(frame => frame !== page.mainFrame()).length;
    throw new Error(`未取得可验证的原型正文（当前路径：${new URL(page.url()).pathname}，子框架：${childFrames}）。请确认分享权限、打开具体 Axure 原型页并登记链接；图片或播放器工具栏不能作为正文。`);
  }
  const content = bodies.map(b => [selected?.title ?? b.title, b.body].join('\n')).join('\n\n');
  const citation = selected && !new URL(selected.url).search ? selected.url : source.href;
  return ['蓝湖原型 · 当前可见正文', citation, content.slice(0, 24000),
    catalog ? '可用页面\n' + catalog : '范围：当前可见页面，未取得完整页面目录。',
    content.length > 24000 ? '正文已截取，可按具体页面重新提问。' : ''].filter(Boolean).join('\n\n');
}

import type { BrowserContext, Frame, Page } from 'playwright-core';
import { LanhuRateLimit, retryAfter } from './lanhu-policy.js';
import { loginRequired } from './document-reader.js';

// A self-hosted installation stays on its registered origin. The hosted player
// also loads its published Axure HTML from a separate Lanhu HTTPS origin.
export function hostedLanhu(url: URL): boolean {
  return url.protocol === 'https:' && !url.port && /(^|\.)lanhuapp\.com$/i.test(url.hostname);
}

export function lanhuOriginAllowed(source: URL, target: URL): boolean {
  return !target.username && !target.password && (source.origin === target.origin || (hostedLanhu(source) && hostedLanhu(target)));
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
    const denied = /^(?:请先登录|请登录后|无权访问|没有访问权限|分享已失效|分享已过期|请输入访问密码|请完成验证|请输入验证码|安全验证|人机验证)/.test(bodyText) ||
      /\/(?:login|signin)(?:\/|$)/i.test(location.pathname) ||
      Array.from(document.querySelectorAll<HTMLElement>('input[type=password]')).some(el => el.checkVisibility({ visibilityProperty: true }));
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
    const base = document.querySelector<HTMLElement>('#base');
    const axureBody = base?.querySelector('.ax_default, [data-label], [id^=u]') ? base : null;
    // A toolbar or document title is not evidence of prototype contents.
    const main = document.querySelector<HTMLElement>('main,article,[role="main"]');
    const semantic = main?.querySelector('h1,h2') && main.querySelector('p,li,td,dd') ? main : null;
    const root = axureBody ?? (contentFrame ? semantic : null);
    const heading = root?.querySelector<HTMLElement>('h1,h2');
    const body = root?.checkVisibility({ visibilityProperty: true }) ? root.innerText.trim().slice(0, 24000) : '';
    return {title: heading?.innerText.trim() || document.title, body, pages, denied};
  }, contentFrame);
}

function safePage(url: string, base: string, source: URL): URL | undefined {
  try {
    const target = new URL(url, base);
    if (lanhuOriginAllowed(source, target) && /^https?:$/.test(target.protocol)) return target;
  } catch { /* A player can expose non-navigable placeholders. */ }
}

async function navigate(page: Page, target: URL, source: URL) {
  const response = await page.goto(target.href, { waitUntil: 'domcontentloaded', timeout: 15_000 });
  if (!lanhuOriginAllowed(source, new URL(page.url()))) throw new Error('原型跳转到其他站点，请在工作区登录或登记最终原型链接。');
  if (response?.status() === 429) throw new LanhuRateLimit(retryAfter(response.headers()['retry-after']));
  if (!response || [401, 403].includes(response.status())) throw new Error(loginRequired);
  if (!response.ok()) throw new Error('原型访问失败，HTTP ' + response.status());
}

async function inspectPlayer(page: Page, source: URL, directoryOnly: boolean) {
  const end = performance.now() + 7000;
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
          } finally { await owner.dispose(); }
        }
        data = await inspect(frame, contentFrame);
      }
      catch (error) {
        if (frame.isDetached() || /execution context was destroyed/i.test(String(error))) continue;
        throw error;
      }
      if (data.denied) throw new Error('原型要求登录或人工验证，或当前分享不可访问，请在工作区试读并确认权限。');
      for (const entry of data.pages) {
        const target = safePage(entry.url, frame.url(), source);
        if (target && !byUrl.has(target.href)) byUrl.set(target.href, { title: entry.title, url: target.href });
      }
      if (data.body) bodies.push({title: data.title, body: data.body, url: frame.url()});
    }
    pages = [...byUrl.values()];
    if (bodies.length || (directoryOnly && pages.length)) return { pages, bodies };
    await new Promise(resolve => setTimeout(resolve, 200));
  } while (performance.now() < end);
  return { pages, bodies: [] };
}

export async function readLanhu(context: BrowserContext, source: URL, query: string, started?: () => void): Promise<string> {
  let backoff: LanhuRateLimit | undefined;
  await context.route('**/*', async route => {
    const request = route.request();
    if (backoff || !['GET','HEAD'].includes(request.method()) || !lanhuOriginAllowed(source, new URL(request.url()))) return route.abort();
    return route.continue();
  });
  const failedDocuments = new Map<string, number>();
  context.on('response', response => {
    if (response.status() === 429 && lanhuOriginAllowed(source, new URL(response.url()))) {
      backoff = new LanhuRateLimit(Math.max(backoff?.until ?? 0, retryAfter(response.headers()['retry-after'])));
    }
    if (response.request().resourceType() === 'document' && response.status() >= 400) {
      failedDocuments.set(response.url().split('#')[0], response.status());
    }
  });
  try { return await readPages(context, source, query, failedDocuments, started); }
  finally { if (backoff) throw backoff; }
}

async function readPages(context: BrowserContext, source: URL, query: string, failedDocuments: Map<string, number>, started?: () => void) {
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  started?.();
  await navigate(page, source, source);
  const directoryOnly = /目录|页面列表|有哪些页|哪些页面|list pages|sitemap/i.test(query);
  const initial = await inspectPlayer(page, source, directoryOnly);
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
  if (selected && !bodies.some(item => item.url === selected.url)) {
    // A second page forces navigation even for same-document hash routes.
    const detail = await context.newPage();
    await navigate(detail, new URL(selected.url), source);
    bodies = (await inspectPlayer(detail, source, false)).bodies;
  }
  if (selected && bodies.some(b => b.url === selected.url)) bodies = bodies.filter(b => b.url === selected.url);
  if (bodies.some(b => failedDocuments.has(b.url.split('#')[0])) ||
      (!bodies.length && [...failedDocuments.values()].some(status => status === 401 || status === 403))) {
    throw new Error('原型页面访问被拒绝，请检查分享权限并重新登录。');
  }
  if (!bodies.length) {
    if (catalog) throw new Error('已取得原型目录，请指定要读取的页面：\n' + catalog);
    throw new Error('未取得可验证的原型正文。请确认分享权限、打开具体 Axure 原型页并登记链接；图片或播放器工具栏不能作为正文。');
  }
  const content = bodies.map(b => [selected?.title ?? b.title, b.body].join('\n')).join('\n\n');
  const citation = selected && !new URL(selected.url).search ? selected.url : source.href;
  return ['蓝湖原型 · 当前可见正文', citation, content.slice(0, 24000),
    catalog ? '可用页面\n' + catalog : '范围：当前可见页面，未取得完整页面目录。',
    content.length > 24000 ? '正文已截取，可按具体页面重新提问。' : ''].filter(Boolean).join('\n\n');
}

import { parseHTML } from 'linkedom';
import { parse as parseYaml } from 'yaml';

export const maxDocumentBytes = 4 * 1024 * 1024;
const outputLimit = 24_000;

export function documentUrl(value: string): URL {
  const url = new URL(value);
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('请使用不含账号密码的 HTTP(S) 文档链接。');
  }
  if (Array.from(url.searchParams.keys()).some(k => /^(access_token|api[_-]?key|password|authorization)$/i.test(k))) {
    throw new Error('请移除链接中的访问凭据，使用「登录此站点」绑定会话。');
  }
  return url;
}

export class BrowserDocumentRequired extends Error {}

export const loginRequired = '需要登录。请在工作区链接中登录此站点，再试读。';

const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });

function terms(text: string): string[] {
  const segments = segmenter.segment(text.toLowerCase());
  return [...new Set(Array.from(segments).filter(s => s.isWordLike && s.segment.length > 1).map(s => s.segment))];
}

export function relevance(query: string, text: string): number {
  return matchTerms(terms(query), text);
}

function matchTerms(words: string[], text: string): number {
  const target = text.toLowerCase();
  return words.reduce((score, term) => score + (target.includes(term) ? term.length : 0), 0);
}

interface Section { title: string; text: string; url: string }
type JsonObject = Record<string, unknown>;
function object(value: unknown): JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as JsonObject : {};
}

// Follow only local JSON Pointers; external refs remain visible as references.
function expand(value: unknown, root: JsonObject, budget: { left: number; characters: number }, depth = 0): unknown {
  if (depth > 12 || --budget.left < 0 || budget.characters <= 0) return '…';
  if (typeof value === 'string') {
    const length = Math.min(value.length, budget.characters, 4000);
    budget.characters -= length;
    return length === value.length ? value : value.slice(0, length) + '…';
  }
  if (Array.isArray(value)) return value.slice(0, 200).map(item => expand(item, root, budget, depth + 1));
  if (!value || typeof value !== 'object') return value;
  const ref = object(value).$ref;
  if (typeof ref === 'string' && ref.startsWith('#/')) {
    let target: unknown = root;
    for (const part of ref.slice(2).split('/')) {
      const key = part.replace(/~1/g, '/').replace(/~0/g, '~');
      const node = object(target);
      target = Object.hasOwn(node, key) ? node[key] : undefined;
    }
    if (target) return expand(target, root, budget, depth + 1);
  }
  return Object.fromEntries(Object.entries(value).slice(0, 200).map(([k, v]) => [k, expand(v, root, budget, depth + 1)]));
}

function apiSections(source: JsonObject, url: URL, query: string, swaggerUi: boolean): Section[] {
  const operations = [];
  const keywords = terms(query);
  for (const [route, item] of Object.entries(object(source.paths))) {
    const pathItem = object(item);
    for (const [verb, value] of Object.entries(pathItem)) {
      if (!/^(get|put|post|delete|patch|options|head|trace)$/.test(verb)) continue;
      const op = object(value);
      const title = [verb.toUpperCase(), route, op.summary, op.operationId].filter(Boolean).join(' ');
      const score = matchTerms(keywords, title + ' ' + String(op.description ?? ''));
      operations.push({ route, verb, title, op, params: pathItem.parameters, score });
    }
  }
  return operations.sort((a,b) => b.score - a.score).slice(0, 30).map(({ route, verb, title, op, params }) => {
    const fragment = new URL(url);
    if (!swaggerUi) fragment.hash = '/paths/' + route.replace(/~/g, '~0').replace(/\//g, '~1') + '/' + verb;
    else if (typeof op.operationId === 'string') {
      const tag = Array.isArray(op.tags) ? op.tags[0] : 'default';
      fragment.hash = '/' + encodeURIComponent(String(tag || 'default')) + '/' + encodeURIComponent(op.operationId);
    }
    const budget = { left: 900, characters: outputLimit };
    const details = object(expand(op, source, budget));
    const inherited = Array.isArray(params) ? params.map(param => object(expand(param, source, budget))) : [];
    const local = Array.isArray(details.parameters) ? details.parameters.map(object) : [];
    details.parameters = [...inherited.filter(base => !local.some(p => p.name === base.name && p.in === base.in)), ...local];
    return { title, url: fragment.href, text: JSON.stringify(details) };
  });
}

export function readDocument(body: string, mime: string, url: URL, query: string, swaggerUi = false): string {
  if (Buffer.byteLength(body) > maxDocumentBytes) throw new Error('文档超过 4 MiB，请登记更具体的章节或接口定义。');
  if (/\/(login|signin|sign-in|oauth2?\/authorize)(\/|$)/i.test(url.pathname)) throw new Error(loginRequired);
  let sections: Section[];
  let title: string;
  if (/json|ya?ml/i.test(mime) || /\.ya?ml$/i.test(url.pathname) || /^(?:\s*\{|openapi:|swagger:)/.test(body.trimStart())) {
    const api = object(parseYaml(body, { maxAliasCount: 20 }));
    if (!api.openapi && !api.swagger) throw new Error('该文件不是 OpenAPI 或 Swagger 定义，请登记文档网页或接口定义链接。');
    title = String(object(api.info).title ?? 'API');
    sections = apiSections(api, url, query, swaggerUi);
  } else if (/html/i.test(mime) || body.trimStart().startsWith('<')) {
    const { document } = parseHTML(body);
    if (document.querySelector('input[type="password"]') || /^(登录|登入|log ?in|sign in)(\s|$|[·|-])/i.test(document.title.trim())) throw new Error(loginRequired);
    if (document.querySelector('#swagger-ui,redoc') && !document.querySelector('.opblock,redoc h2')) {
      throw new BrowserDocumentRequired('等待浏览器加载接口定义。');
    }
    document.querySelectorAll('script,style,nav,footer,form,noscript,template,[hidden],[aria-hidden="true"]').forEach(el => el.remove());
    const root = document.querySelector('main,article,[role="main"]') ?? document.body;
    title = document.title || url.hostname;
    sections = [];
    let section: Section = { title, url: url.href, text: '' };
    function visit(node: Node) {
      if (node.nodeType === 3) { section.text += node.textContent ?? ''; return; }
      const el = node as Element;
      if (/^H[1-6]$/.test(el.tagName)) {
        if (section.text.trim()) sections.push(section);
        const link = new URL(url);
        if (el.id) link.hash = el.id;
        section = { title: el.textContent?.trim() || title, text: '', url: link.href };
        return;
      }
      for (const child of Array.from(node.childNodes)) visit(child);
      if (/^(P|DIV|LI|PRE|BR|TR|TD|SECTION)$/.test(el.tagName)) section.text += '\n';
    }
    visit(root);
    if (section.text.trim()) sections.push(section);
    const keywords = terms(query);
    if (keywords.length) {
      sections = sections.map(section => ({ section, score: matchTerms(keywords, section.title + ' ' + section.text) }))
        .sort((a, b) => b.score - a.score).map(entry => entry.section);
    }
  } else if (/^text\/(plain|markdown)/i.test(mime)) {
    title = url.hostname;
    sections = [{ title, url: url.href, text: body }];
  } else throw new Error('不支持的文档格式，请登记网页或 OpenAPI 定义链接。');
  if (!sections.length || sections.every(section => /^(loading[. …]*|加载中[. …]*|正在加载[. …]*)$/i.test(section.text.trim()))) {
    throw new BrowserDocumentRequired('未读到文档正文，请确认登录状态，或登记 OpenAPI JSON/YAML 链接。');
  }
  const parts = sections.map(s => [s.title, s.url, s.text.trim().replace(/\n\s*\n/g, '\n')].join('\n'));
  const result = [title, ...parts].join('\n\n');
  return result.length <= outputLimit ? result : result.slice(0, outputLimit) + '\n… 内容已截取，可按具体接口或章节重新查询。';
}

export async function fetchStaticDocument(url: URL, query: string,
  cookiesFor?: (target: URL) => Promise<string>): Promise<string> {
  let target = url;
  const signal = AbortSignal.timeout(15_000);
  for (let i = 0; i < 6; i++) {
    const cookie = await cookiesFor?.(target);
    const response = await fetch(target, { redirect: 'manual', cache: 'no-store', signal, headers: cookie ? { cookie } : {} });
    if (response.status >= 300 && response.status < 400 && response.headers.has('location')) {
      await response.body?.cancel();
      target = documentUrl(new URL(response.headers.get('location')!, target).href);
      if (target.origin !== url.origin) throw new Error(loginRequired);
      continue;
    }
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw new Error([401, 403].includes(response.status) ? loginRequired : '文档读取失败 HTTP ' + response.status);
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > maxDocumentBytes) throw new Error('文档超过 4 MiB，请登记更具体的章节或接口定义。');
      chunks.push(chunk);
    }
    const mime = response.headers.get('content-type') ?? '';
    const charset = mime.match(/charset=["']?([^;"'\s]+)/i)?.[1] || 'utf-8';
    return readDocument(new TextDecoder(charset).decode(Buffer.concat(chunks)), mime, target, query);
  }
  throw new Error('文档重定向次数过多。');
}

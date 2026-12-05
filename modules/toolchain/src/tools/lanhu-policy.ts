import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import lockfile from 'proper-lockfile';
import { atomicJson } from '../../runtime/operation-history.mjs';
import { relevance } from './document-reader.js';

const minute = 60_000;
const cooldown = 10 * minute;
const hash = (text: string) => createHash('sha256').update(text).digest('hex');
type Snapshot = { at: number; text: string };
export type LanhuResult = { compactText: string; nextPullAt: number };
export interface LanhuCatalogPage {
  title: string;
  url: string;
  playerUrl?: string;
  syncedAt?: number;
  charCount?: number;
}
export interface LanhuCatalogState {
  url: string;
  updatedAt: number;
  pages: LanhuCatalogPage[];
  selectedUrls: string[];
  selectionRevision?: string;
}
export interface LanhuCachedPage {
  title: string;
  url: string;
  body: string;
  at: number;
}
export interface LanhuQueueState {
  running: boolean;
  cancelled: boolean;
  total: number;
  completed: number;
  skipped: number;
  currentTitle?: string;
  lastError?: string;
  startedAt?: number;
}
const active = new Map<string, Promise<LanhuResult>>();
const activeQueues = new Map<string, LanhuQueueState>();

export class LanhuRateLimit extends Error {
  constructor(readonly until: number) { super('蓝湖限流 HTTP 429'); }
}

export class LanhuAuthError extends Error {}

export function retryAfter(value: string | undefined, now = Date.now()): number {
  const raw = value?.trim() ?? '';
  const date = /^\d+$/.test(raw) ? now + Number(raw) * 1000 :
    /[a-z]{3}/i.test(raw) ? Date.parse(raw) : NaN;
  return Number.isFinite(new Date(date).getTime()) ? date : now + 30 * minute;
}

export function requestsLanhuPull(text: string): boolean {
  const q = text.trim();
  // A quoted command, question about pulling, or negative instruction is not consent.
  const discussion = /不要|不用|不必|禁止|取消|别|是否|怎么|如何|为什么|有没|多久|多长时间|是什么意思|有什么|(?:拉取|刷新)(?:过|了|的|速度|频率)|[吗么][？?]?$|[“”「」`"]|\b(?:not|never|how to|interval|frequency|button)\b/i;
  if (discussion.test(q)) return false;
  return /^(?:请|帮我|请帮我)?\s*(?:重新|再|手动|主动)?\s*(?:拉取|刷新)(?!间隔|按钮|失败|策略|时间)|^(?:please\s+)?(?:refresh|fetch|pull)\b/i.test(q) ||
    /^(?:请)?(?:把|将).{1,80}(?:重新)?拉取(?:一下|一次|最新版本)?[。！!]?$/u.test(q);
}

function read<T>(file: string): T | undefined {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (err) { if ((err as NodeJS.ErrnoException).code === 'ENOENT') return; throw err; }
}

function deadline(file: string): number {
  const state = read<{until:number}>(file);
  if (state === undefined) return 0;
  if (!Number.isFinite(state.until)) throw new Error('蓝湖拉取间隔记录无效，请检查影子存储。');
  return state.until;
}

function lanhuLimitFiles(address: string): { shared: string; service: string; scope: string } {
  const url = new URL(address);
  // All project daemons of this OS user share a single pull slot. Contents remain project-local.
  const shared = path.join(os.homedir(), '.config', 'quiteer-loom', 'lanhu-limits');
  const host = /(^|\.)lanhuapp\.com$/i.test(url.hostname) ? 'lanhuapp.com' : url.origin;
  const service = path.join(shared, 'service-' + hash(host) + '.json');
  // A page deep link in the same document must not reset its cooldown.
  const parts = url.hash.slice(1).split('?');
  const params = new URLSearchParams(url.search);
  for (const [k, v] of new URLSearchParams(parts.at(-1))) if (!params.has(k)) params.set(k, v);
  const doc = params.get('document_id') || params.get('docId') || params.get('project_id') || params.get('projectId') || params.get('pid') || params.get('sid');
  for (const k of ['page', 'p', 'pageId', 'page_id', 'image_id', 'imageId', 'screenId']) url.searchParams.delete(k);
  url.hash = '';
  const scope = path.join(shared, 'source-' + hash(doc ? host + ':' + doc : url.href) + '.json');
  return { shared, service, scope };
}

export function clearLanhuCooldown(address: string): void {
  const { scope } = lanhuLimitFiles(address);
  fs.rmSync(scope, { force: true });
}

function sourceSnapshotKey(address: string): string {
  return hash(new URL(address).href);
}

function sourceCatalogDir(projectDir: string, address: string): string {
  return path.join(projectDir, 'lanhu-snapshots', sourceSnapshotKey(address));
}

function sourceCatalogFile(projectDir: string, address: string): string {
  return path.join(sourceCatalogDir(projectDir, address), 'catalog.json');
}

function cachedPageFile(projectDir: string, address: string, pageUrl: string): string {
  return path.join(sourceCatalogDir(projectDir, address), 'pages', hash(pageUrl) + '.json');
}

export function readLanhuCachedPage(projectDir: string, address: string, pageUrl: string): LanhuCachedPage | null {
  return read<LanhuCachedPage>(cachedPageFile(projectDir, address, pageUrl)) ?? null;
}

function enrichCatalogPages(projectDir: string, address: string, pages: LanhuCatalogPage[]): LanhuCatalogPage[] {
  return pages.map(page => {
    const cached = readLanhuCachedPage(projectDir, address, page.url);
    return {
      title: page.title,
      url: page.url,
      ...(page.playerUrl ? { playerUrl: page.playerUrl } : {}),
      ...(cached?.body?.trim() ? { syncedAt: cached.at, charCount: cached.body.length } : {}),
    };
  });
}

export function getLanhuCatalogState(
  projectDir: string,
  address: string,
): { catalog: LanhuCatalogState | null; queue: LanhuQueueState | null; nextPullAt: number } {
  const { service, scope } = lanhuLimitFiles(address);
  const nextPullAt = Math.max(deadline(scope), deadline(service));
  const queue = activeQueues.get(sourceCatalogDir(projectDir, address)) ?? null;
  const saved = read<LanhuCatalogState>(sourceCatalogFile(projectDir, address));
  if (!saved) return { catalog: null, queue, nextPullAt };
  return {
    catalog: {
      ...saved,
      pages: enrichCatalogPages(projectDir, address, Array.isArray(saved.pages) ? saved.pages : []),
      selectedUrls: Array.isArray(saved.selectedUrls) ? saved.selectedUrls : [],
    },
    queue,
    nextPullAt,
  };
}

// Serialize only catalog edits. Browser/network work never holds this per-project lock.
function editCatalog(projectDir: string, address: string, edit: (previous?: LanhuCatalogState) => LanhuCatalogState) {
  const file = sourceCatalogFile(projectDir, address);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const release = lockfile.lockSync(file, { realpath: false });
  try {
    const previous = read<LanhuCatalogState>(file);
    const next = edit(previous);
    if (next !== previous) atomicJson(file, next);
    return next;
  } finally { release(); }
}

export function saveLanhuCatalog(
  projectDir: string,
  address: string,
  rawPages: Array<{ title: string; url: string; playerUrl?: string }>,
  selectedUrls?: string[],
): { catalog: LanhuCatalogState; nextPullAt: number } {
  const pages = enrichCatalogPages(projectDir, address, rawPages);
  const valid = new Set(pages.map(p => p.url));
  const catalog = editCatalog(projectDir, address, previous => ({
    url: new URL(address).href, updatedAt: Date.now(), pages,
    selectedUrls: (selectedUrls ?? previous?.selectedUrls ?? []).filter(url => valid.has(url)),
    selectionRevision: selectedUrls ? randomUUID() : previous?.selectionRevision,
  }));
  const { service, scope } = lanhuLimitFiles(address);
  return { catalog, nextPullAt: Math.max(deadline(scope), deadline(service)) };
}

export async function syncLanhuCatalog(projectDir: string, address: string, fetchPages: () => Promise<LanhuCatalogPage[]>) {
  const { shared, service, scope } = lanhuLimitFiles(address);
  const directoryLimit = scope + '.catalog';
  fs.mkdirSync(shared, { recursive: true, mode: 0o700 });
  const release = await lockfile.lock(shared, { stale: 60_000 }).catch(err => {
    if ((err as NodeJS.ErrnoException).code === 'ELOCKED') throw new Error('本机已有蓝湖请求正在进行，请稍后同步目录。');
    throw err;
  });
  try {
    const until = Math.max(deadline(directoryLimit), deadline(service));
    if (until > Date.now()) throw new Error('蓝湖目录冷却中，可再次同步的时间为 ' + new Date(until).toISOString());
    atomicJson(directoryLimit, { until: Date.now() + cooldown });
    const pages = await fetchPages();
    return saveLanhuCatalog(projectDir, address, pages);
  } catch (err) {
    if (err instanceof LanhuRateLimit) {
      const until = Math.max(deadline(service), Date.now() + cooldown, err.until);
      atomicJson(service, { until });
      throw new Error('蓝湖返回 429，可再次同步的时间为 ' + new Date(until).toISOString());
    }
    if (err instanceof LanhuAuthError) fs.rmSync(directoryLimit, { force: true });
    throw err;
  } finally {
    await release();
  }
}

export function updateLanhuSelection(projectDir: string, address: string, selectedUrls: string[]): { catalog: LanhuCatalogState; nextPullAt: number } {
  const next = editCatalog(projectDir, address, existing => {
    if (!existing) throw new Error('尚无蓝湖目录，请先点击「同步目录」。');
    const valid = new Set(existing.pages.map(p => p.url));
    return { ...existing, selectedUrls: [...new Set(selectedUrls.filter(url => valid.has(url)))], selectionRevision: randomUUID() };
  });
  next.pages = enrichCatalogPages(projectDir, address, next.pages);
  const { service, scope } = lanhuLimitFiles(address);
  return { catalog: next, nextPullAt: Math.max(deadline(scope), deadline(service)) };
}

function listAllCachedPages(projectDir: string, address: string): LanhuCachedPage[] {
  const catalog = read<LanhuCatalogState>(sourceCatalogFile(projectDir, address));
  return (catalog?.pages ?? []).flatMap(entry => {
    const page = readLanhuCachedPage(projectDir, address, entry.url);
    return page?.body.trim() ? [page] : [];
  });
}

export function searchLanhuCachedPages(projectDir: string, address: string, question: string, newerThan = 0): string | null {
  const pages = listAllCachedPages(projectDir, address).filter(page => page.at >= newerThan);
  if (!pages.length) return null;
  const q = question.trim();
  const qLower = q.toLowerCase();
  const ranked = pages.map(page => {
    const leaf = page.title.split(' / ').at(-1)?.trim().toLowerCase() || '';
    let score = 0;
    if (qLower) {
      if (leaf && qLower.includes(leaf)) score += 20;
      if (qLower.includes(page.title.toLowerCase())) score += 30;
      score += relevance(q, `${page.title}\n${page.body.slice(0, 1200)}`);
    }
    return { page, score };
  }).sort((a, b) => b.score - a.score || b.page.at - a.page.at);

  const chosen = qLower
    ? (ranked.some(item => item.score > 0) ? ranked.filter(item => item.score > 0).slice(0, 3) : ranked.slice(0, 2))
    : ranked.slice(0, 3);
  const chunks: string[] = [];
  let budget = 24000;
  for (const { page } of chosen) {
    const header = `## ${page.title}\n来源：${page.url}\n同步时间：${new Date(page.at).toISOString()}\n`;
    const body = page.body.slice(0, Math.max(500, budget - header.length));
    chunks.push(header + body);
    budget -= header.length + body.length;
    if (budget <= 500) break;
  }
  const catalogList = pages.slice(0, 50).map(p => `- ${p.title}`).join('\n');
  return [
    `[蓝湖本地分页缓存 · 已同步 ${pages.length} 页]`,
    chunks.join('\n\n---\n\n'),
    `已同步页面列表\n${catalogList}`,
  ].join('\n\n');
}

export async function pullLanhuSelectedPages(
  projectDir: string,
  address: string,
  selectedUrls: string[],
  fetchBatch: (
    targets: Array<{ title: string; url: string }>,
    started: () => void,
    onPage: (page: LanhuCachedPage) => void,
    shouldAbort: () => boolean,
  ) => Promise<LanhuCachedPage[]>,
  options: { skipCached?: boolean; queueState?: LanhuQueueState } = {},
): Promise<{ catalog: LanhuCatalogState; pulledCount: number; skippedCount: number; nextPullAt: number; message?: string }> {
  const { catalog: existing } = getLanhuCatalogState(projectDir, address);
  if (!existing || !existing.pages.length) throw new Error('尚无蓝湖目录，请先点击「同步目录」。');
  const wantedSet = new Set(selectedUrls);
  const allTargets = existing.pages
    .filter(p => wantedSet.has(p.url))
    .map(p => ({ title: p.title, url: p.url }));
  if (!allTargets.length) throw new Error('请至少勾选一个要拉取的原型页面。');

  const targets = options.skipCached === false
    ? allTargets
    : allTargets.filter(t => !readLanhuCachedPage(projectDir, address, t.url)?.body?.trim());

  const skippedCount = allTargets.length - targets.length;
  if (!targets.length) {
    const saved = updateLanhuSelection(projectDir, address, allTargets.map(page => page.url));
    return { ...saved, pulledCount: 0, skippedCount, message: `所选 ${skippedCount} 页均有缓存，已跳过拉取。` };
  }
  if (options.queueState) {
    options.queueState.total = targets.length;
    options.queueState.skipped = skippedCount;
  }

  const { shared, service, scope } = lanhuLimitFiles(address);
  const next = () => Math.max(deadline(scope), deadline(service));
  fs.mkdirSync(shared, { recursive: true, mode: 0o700 });
  let release: () => Promise<void>;
  try { release = await lockfile.lock(shared, { stale: 60_000 }); }
  catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ELOCKED') throw err;
    return { catalog: existing, pulledCount: 0, skippedCount, nextPullAt: next(), message: '本机已有蓝湖拉取正在进行，请稍后重试。' };
  }
  let marked = false;
  const persistedUrls = new Set<string>();
  const persistPage = (page: LanhuCachedPage) => {
    if (!page.body.trim()) return;
    const at = page.at || Date.now();
    atomicJson(cachedPageFile(projectDir, address, page.url), { ...page, at });
    persistedUrls.add(page.url);
    if (options.queueState) {
      options.queueState.completed = persistedUrls.size;
      options.queueState.currentTitle = page.title;
    }
  };
  // Historically a successful pull also saves the requested selection. Commit it only if
  // an editor has not saved a newer one (even if they explicitly re-selected the same URLs).
  const finishSelection = () => {
    const requested = allTargets.map(page => page.url);
    if (JSON.stringify(requested) === JSON.stringify(existing.selectedUrls)) return;
    try {
      editCatalog(projectDir, address, current => {
        if (!current) throw new Error('蓝湖目录已移除。');
        if (current.selectionRevision !== existing.selectionRevision) return current;
        const valid = new Set(current.pages.map(page => page.url));
        return { ...current, selectedUrls: requested.filter(url => valid.has(url)), selectionRevision: randomUUID() };
      });
    } catch (err) {
      // A concurrent explicit edit owns the catalog; its selection takes precedence.
      if ((err as NodeJS.ErrnoException).code !== 'ELOCKED') throw err;
    }
  };
  try {
    const until = next();
    if (until > Date.now()) {
      return { catalog: existing, pulledCount: 0, skippedCount, nextPullAt: until, message: '蓝湖冷却中，可再次拉取的时间为 ' + new Date(until).toISOString() };
    }
    const fetched = await fetchBatch(targets, () => {
      marked = true;
      atomicJson(scope, { until: Date.now() + cooldown });
    }, persistPage, () => Boolean(options.queueState?.cancelled));
    for (const page of fetched) {
      if (!persistedUrls.has(page.url)) persistPage(page);
    }
    if (!persistedUrls.size) {
      if (marked) fs.rmSync(scope, { force: true });
      throw new Error('所选页面未提取到正文，已有快照已保留。');
    }
    finishSelection();
    const updated = getLanhuCatalogState(projectDir, address);
    const missed = targets.length - persistedUrls.size;
    return {
      catalog: updated.catalog ?? existing,
      pulledCount: persistedUrls.size,
      skippedCount,
      nextPullAt: next(),
      message: missed ? `已保存 ${persistedUrls.size} 页，另有 ${missed} 页未提取到正文。` : undefined,
    };
  } catch (err) {
    if (err instanceof LanhuRateLimit) {
      const until = Math.max(next(), err.until);
      atomicJson(service, { until });
      if (persistedUrls.size) finishSelection();
      const partialNote = persistedUrls.size > 0 ? ` 已保存前 ${persistedUrls.size} 页。` : '';
      throw new Error('蓝湖返回 429，可再次手动拉取的时间为 ' + new Date(until).toISOString() + '。' + partialNote);
    }
    if (persistedUrls.size) finishSelection();
    if (err instanceof LanhuAuthError && marked && !persistedUrls.size) fs.rmSync(scope, { force: true });
    throw err;
  } finally {
    await release();
  }
}

export function enqueueLanhuSelectedPages(
  projectDir: string,
  address: string,
  selectedUrls: string[],
  fetchBatch: (
    targets: Array<{ title: string; url: string }>,
    started: () => void,
    onPage: (page: LanhuCachedPage) => void,
    shouldAbort: () => boolean,
  ) => Promise<LanhuCachedPage[]>,
): { catalog: LanhuCatalogState; queue: LanhuQueueState; nextPullAt: number; message?: string } {
  const key = sourceCatalogDir(projectDir, address);
  const current = getLanhuCatalogState(projectDir, address);
  if (!current.catalog || !current.catalog.pages.length) {
    throw new Error('尚无蓝湖目录，请先点击「同步目录」。');
  }
  if (current.queue?.running) {
    return {
      catalog: current.catalog,
      queue: current.queue,
      nextPullAt: current.nextPullAt,
      message: `拉取队列正在执行中（${current.queue.completed} / ${current.queue.total}）。`,
    };
  }
  const wantedSet = new Set(selectedUrls);
  const allTargets = current.catalog.pages.filter(p => wantedSet.has(p.url));
  if (!allTargets.length) throw new Error('请至少勾选一个要拉取的原型页面。');
  const savedSel = updateLanhuSelection(projectDir, address, allTargets.map(p => p.url));

  const queue: LanhuQueueState = {
    running: true,
    cancelled: false,
    total: allTargets.length,
    completed: 0,
    skipped: 0,
    startedAt: Date.now(),
  };
  activeQueues.set(key, queue);

  if (allTargets.every(page => page.syncedAt !== undefined)) {
    queue.running = false;
    queue.total = 0;
    queue.skipped = allTargets.length;
    return { ...savedSel, queue, message: `所选 ${queue.skipped} 页均有缓存，已跳过拉取。` };
  }

  void pullLanhuSelectedPages(projectDir, address, selectedUrls, fetchBatch, { queueState: queue })
    .then(res => {
      if (res.message) queue.lastError = res.message;
    })
    .catch(err => {
      queue.lastError = err instanceof Error ? err.message : String(err);
    })
    .finally(() => {
      queue.running = false;
      queue.currentTitle = undefined;
    });

  return {
    catalog: savedSel.catalog,
    queue,
    nextPullAt: savedSel.nextPullAt,
  };
}

export function cancelLanhuQueue(projectDir: string, address: string): { catalog: LanhuCatalogState | null; queue: LanhuQueueState | null; nextPullAt: number } {
  const key = sourceCatalogDir(projectDir, address);
  const queue = activeQueues.get(key);
  if (queue && queue.running) queue.cancelled = true;
  return getLanhuCatalogState(projectDir, address);
}

export async function readLanhuSnapshot(projectDir: string, address: string, refresh: boolean,
  fetchPage: (started: () => void) => Promise<string>, question = ''): Promise<LanhuResult> {
  const key = hash(new URL(address).href);
  const file = path.join(projectDir, 'lanhu-snapshots', key + '.json');
  const { shared, service, scope } = lanhuLimitFiles(address);
  const next = () => Math.max(deadline(scope), deadline(service));
  function local(nextPullAt: number, message = ''): LanhuResult {
    const snapshot = read<Snapshot>(file);
    const paged = searchLanhuCachedPages(projectDir, address, question, snapshot?.at);
    if (paged) return { compactText: [message, paged].filter(Boolean).join('\n'), nextPullAt };
    const content = snapshot ? '[蓝湖本地快照 · 上次拉取 ' + new Date(snapshot.at).toISOString() + ']\n' + snapshot.text :
      '尚无这条蓝湖链接的本地快照。请先在桌面端勾选目录并拉取，或明确说「拉取蓝湖原型」。';
    return { compactText: [message, content].filter(Boolean).join('\n'), nextPullAt };
  }
  if (!refresh) return local(next());
  const pending = active.get(file);
  if (pending) return pending;
  const job = (async () => {
    fs.mkdirSync(shared, { recursive: true, mode: 0o700 });
    let release: () => Promise<void>;
    try { release = await lockfile.lock(shared, { stale: 60_000 }); }
    catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ELOCKED') throw err;
      return local(next(), '本机已有蓝湖拉取正在进行，请稍后手动重试。');
    }
    let marked = false;
    const previousScopeUntil = deadline(scope);
    try {
      const until = next();
      if (until > Date.now()) return local(until, '蓝湖冷却中，可再次拉取的时间为 ' + new Date(until).toISOString());
      const text = await fetchPage(() => {
        marked = true;
        atomicJson(scope, { until: Date.now() + cooldown });
      });
      const at = Date.now();
      atomicJson(file, { at, text });
      return { compactText: '[本次主动拉取蓝湖 · ' + new Date(at).toISOString() + ']\n' + text, nextPullAt: next() };
    } catch (err) {
      if (err instanceof LanhuRateLimit) {
        const until = Math.max(next(), err.until);
        atomicJson(service, {until});
        throw new Error('蓝湖返回 429，可再次手动拉取的时间为 ' + new Date(until).toISOString() + '。本次未更新快照。');
      }
      if (err instanceof LanhuAuthError && marked) {
        if (previousScopeUntil > Date.now()) atomicJson(scope, { until: previousScopeUntil });
        else fs.rmSync(scope, { force: true });
      }
      throw err;
    } finally { await release(); }
  })();
  active.set(file, job);
  try { return await job; } finally { active.delete(file); }
}

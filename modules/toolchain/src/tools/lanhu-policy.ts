import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import lockfile from 'proper-lockfile';
import { atomicJson } from '../../runtime/operation-history.mjs';
import { relevance } from '../../runtime/text-relevance.mjs';

export const LANHU_PLUGIN_ID = 'lanhu-design';

export function lanhuSnapshots(projectDir: string): string {
  return path.join(projectDir, 'plugins', LANHU_PLUGIN_ID, 'snapshots');
}

export function migrateSnapshots(projectDir: string): void {
  const legacy = path.join(projectDir, 'lanhu-snapshots');
  const oldRoot = fs.lstatSync(legacy, { throwIfNoEntry: false });
  if (!oldRoot) return;
  const destination = lanhuSnapshots(projectDir);
  if (!oldRoot.isDirectory() || oldRoot.isSymbolicLink() || fs.existsSync(destination)) {
    throw new Error('蓝湖快照无法迁移，请检查旧目录和插件缓存。');
  }
  const pending = [legacy];
  for (let entry = pending.pop(); entry !== undefined; entry = pending.pop()) {
    const stat = fs.lstatSync(entry);
    if (stat.isSymbolicLink() || (!stat.isDirectory() && (!stat.isFile() || stat.nlink !== 1))) {
      throw new Error('蓝湖旧缓存含有无法安全迁移的文件。');
    }
    if (stat.isDirectory()) for (const child of fs.readdirSync(entry)) pending.push(path.join(entry, child));
  }
  fs.renameSync(legacy, destination);
}

const minute = 60_000;
const cooldown = 10 * minute;
const hash = (text: string) => createHash('sha256').update(text).digest('hex');
type Snapshot = { at: number; text: string };
export type LanhuResult = { compactText: string; nextPullAt: number };
export interface LanhuFailedPage {
  title: string;
  url: string;
  reason?: string;
}
export interface LanhuCatalogPage {
  title: string;
  url: string;
  playerUrl?: string;
  syncedAt?: number;
  charCount?: number;
  blank?: true;
}
export interface LanhuCatalogState {
  url: string;
  updatedAt: number;
  pages: LanhuCatalogPage[];
  selectedUrls: string[];
  selectionRevision?: string;
  failedPages?: LanhuFailedPage[];
}
export interface LanhuCachedPage {
  title: string;
  url: string;
  body: string;
  blank?: true;
  at: number;
  screenshotPath?: string;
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
  failedPages?: LanhuFailedPage[];
}
const active = new Map<string, Promise<LanhuResult>>();
const activeQueues = new Map<string, LanhuQueueState>();

export class LanhuRateLimit extends Error {
  constructor(readonly until: number) { super('蓝湖限流 HTTP 429'); }
}

export class LanhuAuthError extends Error {}

// Expected service throttling leaves the plugin recoverable when the window expires.
export class LanhuDeferredError extends Error {}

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
  return path.join(lanhuSnapshots(projectDir), sourceSnapshotKey(address));
}

function sourceCatalogFile(projectDir: string, address: string): string {
  return path.join(sourceCatalogDir(projectDir, address), 'catalog.json');
}

function cachedPageFile(projectDir: string, address: string, pageUrl: string): string {
  return path.join(sourceCatalogDir(projectDir, address), 'pages', hash(pageUrl) + '.json');
}

function isConfirmedBlank(page: { body: string; blank?: true }): boolean {
  return page.blank === true && page.body === '';
}

type StoredPage = Omit<LanhuCachedPage, 'screenshotPath'> & { screenshotHash?: string };

function screenshotFile(pageFile: string, digest?: string): string | undefined {
  if (typeof digest !== 'string' || !/^[0-9a-f]{64}$/.test(digest)) return;
  return pageFile.slice(0, -'.json'.length) + '-' + digest + '.png';
}

export function readLanhuCachedPage(projectDir: string, address: string, pageUrl: string): LanhuCachedPage | null {
  const file = cachedPageFile(projectDir, address, pageUrl);
  const cached = read<StoredPage>(file);
  if (!cached || typeof cached.body !== 'string' || (!cached.body.trim() && !isConfirmedBlank(cached))) return null;
  const { screenshotHash, ...page } = cached;
  const screenshotPath = screenshotFile(file, screenshotHash);
  return screenshotPath && fs.existsSync(screenshotPath) ? { ...page, screenshotPath } : page;
}

function enrichCatalogPages(projectDir: string, address: string, pages: LanhuCatalogPage[]): LanhuCatalogPage[] {
  return pages.map(page => {
    const cached = readLanhuCachedPage(projectDir, address, page.url);
    return {
      title: page.title,
      url: page.url,
      ...(page.playerUrl ? { playerUrl: page.playerUrl } : {}),
      ...(cached ? { syncedAt: cached.at, charCount: cached.body.length, ...(isConfirmedBlank(cached) && { blank: true }) } : {}),
    };
  });
}

export function getLanhuCatalogState(
  projectDir: string,
  address: string,
): { catalog: LanhuCatalogState | null; queue: LanhuQueueState | null; nextPullAt: number; serviceNextPullAt: number } {
  const { service, scope } = lanhuLimitFiles(address);
  const serviceNextPullAt = deadline(service);
  const nextPullAt = Math.max(deadline(scope), serviceNextPullAt);
  const queue = activeQueues.get(sourceCatalogDir(projectDir, address)) ?? null;
  const saved = read<LanhuCatalogState>(sourceCatalogFile(projectDir, address));
  if (!saved) return { catalog: null, queue, nextPullAt, serviceNextPullAt };
  const pages = enrichCatalogPages(projectDir, address, Array.isArray(saved.pages) ? saved.pages : []);
  const valid = new Set(pages.map(p => p.url));
  const failedPages = Array.isArray(saved.failedPages) ? saved.failedPages.filter(p => valid.has(p.url)) : [];
  const { failedPages: _ignoredFailed, ...rest } = saved;
  return {
    catalog: {
      ...rest,
      pages,
      selectedUrls: Array.isArray(saved.selectedUrls) ? saved.selectedUrls : [],
      ...(failedPages.length ? { failedPages } : {}),
    },
    queue,
    nextPullAt,
    serviceNextPullAt,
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

function recordCatalogFailures(
  projectDir: string,
  address: string,
  succeededUrls: Set<string>,
  failedPages: LanhuFailedPage[],
): void {
  try {
    editCatalog(projectDir, address, current => {
      if (!current) throw new Error('蓝湖目录已移除。');
      const valid = new Set(current.pages.map(page => page.url));
      const merged = new Map<string, LanhuFailedPage>();
      for (const item of current.failedPages ?? []) {
        if (valid.has(item.url) && !succeededUrls.has(item.url)) merged.set(item.url, item);
      }
      for (const item of failedPages) {
        if (valid.has(item.url) && !succeededUrls.has(item.url)) merged.set(item.url, item);
      }
      const { failedPages: _prevFailed, ...rest } = current;
      const nextFailed = [...merged.values()];
      return nextFailed.length ? { ...rest, failedPages: nextFailed } : rest;
    });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ELOCKED') throw err;
  }
}

export function saveLanhuCatalog(
  projectDir: string,
  address: string,
  rawPages: Array<{ title: string; url: string; playerUrl?: string }>,
  selectedUrls?: string[],
): { catalog: LanhuCatalogState; nextPullAt: number } {
  const pages = enrichCatalogPages(projectDir, address, rawPages);
  const valid = new Set(pages.map(p => p.url));
  const catalog = editCatalog(projectDir, address, previous => {
    const failedPages = previous?.failedPages?.filter(p => valid.has(p.url)) ?? [];
    return {
      url: new URL(address).href, updatedAt: Date.now(), pages,
      selectedUrls: (selectedUrls ?? previous?.selectedUrls ?? []).filter(url => valid.has(url)),
      selectionRevision: selectedUrls ? randomUUID() : previous?.selectionRevision,
      ...(failedPages.length ? { failedPages } : {}),
    };
  });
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
    if (until > Date.now()) throw new LanhuDeferredError('蓝湖目录冷却中，可再次同步的时间为 ' + new Date(until).toISOString());
    atomicJson(directoryLimit, { until: Date.now() + cooldown });
    const pages = await fetchPages();
    return saveLanhuCatalog(projectDir, address, pages);
  } catch (err) {
    if (err instanceof LanhuRateLimit) {
      const until = Math.max(deadline(service), Date.now() + cooldown, err.until);
      atomicJson(service, { until });
      throw new LanhuDeferredError('蓝湖返回 429，可再次同步的时间为 ' + new Date(until).toISOString());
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
    return page ? [page] : [];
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
    const body = isConfirmedBlank(page) ? '已确认空白页（0 字）' : page.body.slice(0, Math.max(500, budget - header.length));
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

type LanhuCapturedPage = Omit<LanhuCachedPage, 'screenshotPath'> & { screenshot?: Buffer };

export type LanhuBatchFetcher = (
  targets: Array<{ title: string; url: string }>,
  started: () => void,
  onPage: (page: LanhuCapturedPage) => void,
  shouldAbort: () => boolean,
) => Promise<LanhuCapturedPage[]>;

export type LanhuPullResult = {
  catalog: LanhuCatalogState;
  pulledCount: number;
  skippedCount: number;
  nextPullAt: number;
  message?: string;
};

function selectedPages(catalog: LanhuCatalogState, selectedUrls: string[]) {
  if (!catalog.pages.length) throw new Error('尚无蓝湖目录，请先点击「同步目录」。');
  const wanted = new Set(selectedUrls);
  const selected = catalog.pages.filter(page => wanted.has(page.url));
  if (!selected.length) throw new Error('请至少勾选一个要拉取的原型页面。');
  return selected;
}

function startLanhuPull(
  projectDir: string, address: string, catalog: LanhuCatalogState,
  selected: LanhuCatalogPage[], targets: LanhuCatalogPage[], fetchBatch: LanhuBatchFetcher,
  queue?: LanhuQueueState,
  options?: { ignoreScopeCooldown?: boolean; preserveSelection?: boolean },
) {
  const { shared, service, scope } = lanhuLimitFiles(address);
  fs.mkdirSync(shared, { recursive: true, mode: 0o700 });
  let release: () => void;
  try { release = lockfile.lockSync(shared, { stale: 60_000 }); }
  catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ELOCKED') throw err;
    const serviceUntil = deadline(service);
    return {
      nextPullAt: Math.max(deadline(scope), serviceUntil),
      serviceNextPullAt: serviceUntil,
      message: '本机已有蓝湖拉取正在进行，请稍后重试。',
    };
  }
  let serviceUntil: number;
  let nextPullAt: number;
  let effectiveLimit: number;
  try {
    serviceUntil = deadline(service);
    nextPullAt = Math.max(deadline(scope), serviceUntil);
    effectiveLimit = options?.ignoreScopeCooldown ? serviceUntil : nextPullAt;
    if (effectiveLimit <= Date.now()) {
      const saved = queue && !options?.preserveSelection
        ? updateLanhuSelection(projectDir, address, selected.map(p => p.url)).catalog
        : catalog;
      const completion = fetchSelectedPages(
        projectDir, address, saved, selected, targets, fetchBatch, queue,
        { preserveSelection: options?.preserveSelection },
      ).finally(release);
      return { catalog: saved, completion, nextPullAt, serviceNextPullAt: serviceUntil };
    }
  } catch (err) {
    release();
    throw err;
  }
  release();
  return {
    nextPullAt: effectiveLimit,
    serviceNextPullAt: serviceUntil,
    message: (options?.ignoreScopeCooldown ? '蓝湖返回 429 限流中，可再次重试的时间为 ' : '蓝湖冷却中，可再次拉取的时间为 ') + new Date(effectiveLimit).toISOString(),
  };
}

async function fetchSelectedPages(
  projectDir: string, address: string, existing: LanhuCatalogState,
  allTargets: LanhuCatalogPage[], targets: LanhuCatalogPage[], fetchBatch: LanhuBatchFetcher,
  queue?: LanhuQueueState,
  options?: { preserveSelection?: boolean },
): Promise<LanhuPullResult> {
  const { service, scope } = lanhuLimitFiles(address);
  const next = () => Math.max(deadline(scope), deadline(service));
  const skippedCount = allTargets.length - targets.length;
  let marked = false;
  let failuresRecorded = false;
  const persistedUrls = new Set<string>();
  const preservedUrls = new Set<string>();
  const persistPage = ({ screenshot, ...page }: LanhuCapturedPage) => {
    const blank = isConfirmedBlank(page);
    if (!page.body.trim() && !blank) return;
    const at = page.at || Date.now();
    const file = cachedPageFile(projectDir, address, page.url);
    const previous = read<StoredPage>(file);
    if (blank && previous?.body?.trim()) {
      preservedUrls.add(page.url);
      return;
    }
    const screenshotHash = screenshot && createHash('sha256').update(screenshot).digest('hex');
    const screenshotPath = screenshotFile(file, screenshotHash);
    let added = false;
    try {
      if (screenshot && screenshotPath && !fs.existsSync(screenshotPath)) {
        fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
        const temp = file + '.' + randomUUID() + '.tmp';
        try {
          fs.writeFileSync(temp, screenshot, { flag: 'wx', mode: 0o600 });
          fs.renameSync(temp, screenshotPath);
          added = true;
        } finally { fs.rmSync(temp, { force: true }); }
      }
      atomicJson(file, { ...page, at, screenshotHash });
    } catch (error) {
      if (added && screenshotPath) fs.rmSync(screenshotPath, { force: true });
      throw error;
    }
    const previousScreenshot = screenshotFile(file, previous?.screenshotHash);
    if (previousScreenshot && previousScreenshot !== screenshotPath) {
      try { fs.rmSync(previousScreenshot, { force: true }); }
      catch { /* An unreferenced screenshot remains eligible for cache clear. */ }
    }
    persistedUrls.add(page.url);
    if (queue) {
      queue.completed = persistedUrls.size;
      queue.currentTitle = page.title;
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
    const fetched = await fetchBatch(targets, () => {
      marked = true;
      atomicJson(scope, { until: Math.max(deadline(scope), Date.now() + cooldown) });
    }, persistPage, () => Boolean(queue?.cancelled));
    for (const page of fetched) {
      if (!persistedUrls.has(page.url)) persistPage(page);
    }
    const reason = queue?.cancelled ? '队列已手动停止' : '未提取到正文';
    const missedPages: LanhuFailedPage[] = targets
      .filter(p => !persistedUrls.has(p.url))
      .map(p => ({
        title: p.title, url: p.url,
        reason: !queue?.cancelled && preservedUrls.has(p.url) ? '本次原型为空白页，已保留上次有效正文和截图。' : reason,
      }));
    if (queue) queue.failedPages = missedPages.length ? missedPages : undefined;
    recordCatalogFailures(projectDir, address, persistedUrls, missedPages);
    failuresRecorded = true;
    if (!persistedUrls.size) {
      if (queue?.cancelled) {
        const updated = getLanhuCatalogState(projectDir, address);
        return {
          catalog: updated.catalog ?? existing,
          pulledCount: 0,
          skippedCount,
          nextPullAt: next(),
          message: `已停止队列，尚有 ${missedPages.length} 页未拉取。`,
        };
      }
      throw new Error('所选页面未提取到正文，已有快照已保留。');
    }
    if (!options?.preserveSelection) finishSelection();
    const updated = getLanhuCatalogState(projectDir, address);
    const missed = missedPages.length;
    const message = missed
      ? (queue?.cancelled
        ? `已停止队列，已保存 ${persistedUrls.size} 页，另有 ${missed} 页未拉取。`
        : `已保存 ${persistedUrls.size} 页，另有 ${missed} 页未提取到正文。`)
      : undefined;
    return {
      catalog: updated.catalog ?? existing,
      pulledCount: persistedUrls.size,
      skippedCount,
      nextPullAt: next(),
      message,
    };
  } catch (err) {
    if (!failuresRecorded) {
      const reason = queue?.cancelled
        ? '队列已手动停止'
        : err instanceof LanhuRateLimit
          ? '蓝湖限流 HTTP 429'
          : (err instanceof Error ? err.message : String(err));
      const missedPages: LanhuFailedPage[] = targets
        .filter(p => !persistedUrls.has(p.url))
        .map(p => ({ title: p.title, url: p.url, reason }));
      if (queue) queue.failedPages = missedPages.length ? missedPages : undefined;
      recordCatalogFailures(projectDir, address, persistedUrls, missedPages);
    }
    if (err instanceof LanhuRateLimit) {
      const until = Math.max(next(), err.until);
      atomicJson(service, { until });
      if (persistedUrls.size && !options?.preserveSelection) finishSelection();
      const partialNote = persistedUrls.size > 0 ? ` 已保存前 ${persistedUrls.size} 页。` : '';
      throw new LanhuDeferredError('蓝湖返回 429，可再次手动拉取的时间为 ' + new Date(until).toISOString() + '。' + partialNote);
    }
    if (persistedUrls.size && !options?.preserveSelection) finishSelection();
    if (err instanceof LanhuAuthError && marked && !persistedUrls.size) fs.rmSync(scope, { force: true });
    throw err;
  }
}

export async function pullLanhuSelectedPages(
  projectDir: string, address: string, selectedUrls: string[], fetchBatch: LanhuBatchFetcher,
  options: { skipCached?: boolean } = {},
): Promise<LanhuPullResult> {
  const { catalog } = getLanhuCatalogState(projectDir, address);
  if (!catalog) throw new Error('尚无蓝湖目录，请先点击「同步目录」。');
  const selected = selectedPages(catalog, selectedUrls);
  const targets = options.skipCached === false ? selected : selected.filter(page => page.syncedAt === undefined);
  const skippedCount = selected.length - targets.length;
  if (!targets.length) {
    const saved = updateLanhuSelection(projectDir, address, selected.map(page => page.url));
    return { ...saved, pulledCount: 0, skippedCount, message: `所选 ${skippedCount} 页均有缓存，已跳过拉取。` };
  }
  const result = startLanhuPull(projectDir, address, catalog, selected, targets, fetchBatch);
  return result.completion ?? { catalog, nextPullAt: result.nextPullAt, pulledCount: 0, skippedCount, message: result.message };
}

export function enqueueLanhuSelectedPages(
  projectDir: string, address: string, selectedUrls: string[], fetchBatch: LanhuBatchFetcher,
  options: { skipCached?: boolean; track?: (completion: Promise<LanhuPullResult>) => void } = {},
): { catalog: LanhuCatalogState; queue: LanhuQueueState; nextPullAt: number; serviceNextPullAt: number; message?: string } {
  const key = sourceCatalogDir(projectDir, address);
  const current = getLanhuCatalogState(projectDir, address);
  if (!current.catalog) throw new Error('尚无蓝湖目录，请先点击「同步目录」。');
  if (current.queue?.running) {
    return {
      catalog: current.catalog, queue: current.queue, nextPullAt: current.nextPullAt, serviceNextPullAt: current.serviceNextPullAt,
      message: `拉取队列正在执行中（${current.queue.completed} / ${current.queue.total}）。`,
    };
  }
  const selected = selectedPages(current.catalog, selectedUrls);
  const targets = options.skipCached === false ? selected : selected.filter(page => page.syncedAt === undefined);
  const queue: LanhuQueueState = {
    running: targets.length > 0, cancelled: false, total: targets.length,
    completed: 0, skipped: selected.length - targets.length, startedAt: Date.now(),
  };
  if (!targets.length) {
    const saved = updateLanhuSelection(projectDir, address, selected.map(page => page.url));
    activeQueues.set(key, queue);
    return { ...saved, serviceNextPullAt: current.serviceNextPullAt, queue, message: `所选 ${queue.skipped} 页均有缓存，已跳过拉取。` };
  }

  const result = startLanhuPull(projectDir, address, current.catalog, selected, targets, fetchBatch, queue);
  if (!result.completion) throw new LanhuDeferredError('本次未入队。' + result.message);
  activeQueues.set(key, queue);
  options.track?.(result.completion);
  void result.completion.then(res => {
    if (res.message) queue.lastError = res.message;
  }).catch(err => {
    queue.lastError = err instanceof Error ? err.message : String(err);
  }).finally(() => {
    queue.running = false;
    queue.currentTitle = undefined;
  });
  return { catalog: result.catalog, queue, nextPullAt: result.nextPullAt, serviceNextPullAt: result.serviceNextPullAt };
}

export function retryFailedLanhuPages(
  projectDir: string,
  address: string,
  fetchBatch: LanhuBatchFetcher,
  selectedUrls?: string[],
  track?: (completion: Promise<LanhuPullResult>) => void,
): { catalog: LanhuCatalogState; queue: LanhuQueueState; nextPullAt: number; serviceNextPullAt: number; message?: string } {
  const key = sourceCatalogDir(projectDir, address);
  const current = getLanhuCatalogState(projectDir, address);
  if (!current.catalog) throw new Error('尚无蓝湖目录，请先点击「同步目录」。');
  if (current.queue?.running) {
    return {
      catalog: current.catalog,
      queue: current.queue,
      nextPullAt: current.nextPullAt,
      serviceNextPullAt: current.serviceNextPullAt,
      message: `拉取队列正在执行中（${current.queue.completed} / ${current.queue.total}）。`,
    };
  }
  // A finished queue only describes its own batch. The catalog retains failures from other batches.
  const failedEntries = current.catalog.failedPages ?? [];
  const filterSet = selectedUrls?.length ? new Set(selectedUrls) : null;
  const pageByUrl = new Map(current.catalog.pages.map(page => [page.url, page]));
  const targets: LanhuCatalogPage[] = [];
  const seen = new Set<string>();
  for (const item of failedEntries) {
    if (filterSet && !filterSet.has(item.url)) continue;
    if (seen.has(item.url)) continue;
    const page = pageByUrl.get(item.url);
    if (!page) continue;
    seen.add(item.url);
    targets.push(page);
  }
  if (!targets.length) throw new Error('当前没有可重新拉取的失败页面。');
  const queue: LanhuQueueState = {
    running: true,
    cancelled: false,
    total: targets.length,
    completed: 0,
    skipped: 0,
    startedAt: Date.now(),
  };
  const result = startLanhuPull(
    projectDir,
    address,
    current.catalog,
    targets,
    targets,
    fetchBatch,
    queue,
    { ignoreScopeCooldown: true, preserveSelection: true },
  );
  if (!result.completion) throw new LanhuDeferredError('本次未入队。' + result.message);
  activeQueues.set(key, queue);
  track?.(result.completion);
  void result.completion.then(res => {
    if (res.message) queue.lastError = res.message;
  }).catch(err => {
    queue.lastError = err instanceof Error ? err.message : String(err);
  }).finally(() => {
    queue.running = false;
    queue.currentTitle = undefined;
  });
  return { catalog: result.catalog, queue, nextPullAt: result.nextPullAt, serviceNextPullAt: result.serviceNextPullAt };
}

export function cancelLanhuQueue(projectDir: string, address: string): { catalog: LanhuCatalogState | null; queue: LanhuQueueState | null; nextPullAt: number } {
  const key = sourceCatalogDir(projectDir, address);
  const queue = activeQueues.get(key);
  if (queue && queue.running) queue.cancelled = true;
  return getLanhuCatalogState(projectDir, address);
}

type SnapshotFetcher = (started: () => void) => Promise<string>;

export async function readLanhuSnapshot(
  projectDir: string, address: string, refresh: boolean, fetchPage: SnapshotFetcher, question = '',
  execute?: (run: (fetch: SnapshotFetcher) => Promise<LanhuResult>) => Promise<LanhuResult>,
): Promise<LanhuResult> {
  const key = hash(new URL(address).href);
  const file = path.join(lanhuSnapshots(projectDir), key + '.json');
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
  const run = async (fetch: SnapshotFetcher): Promise<LanhuResult> => {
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
      const text = await fetch(() => {
        marked = true;
        atomicJson(scope, { until: Date.now() + cooldown });
      });
      if (!text.trim()) throw new Error('蓝湖页面未提取到正文，已有快照已保留。');
      const at = Date.now();
      atomicJson(file, { at, text });
      return { compactText: '[本次主动拉取蓝湖 · ' + new Date(at).toISOString() + ']\n' + text, nextPullAt: next() };
    } catch (err) {
      if (err instanceof LanhuRateLimit) {
        const until = Math.max(next(), err.until);
        atomicJson(service, {until});
        throw new LanhuDeferredError('蓝湖返回 429，可再次手动拉取的时间为 ' + new Date(until).toISOString() + '。本次未更新快照。');
      }
      if (err instanceof LanhuAuthError && marked) {
        if (previousScopeUntil > Date.now()) atomicJson(scope, { until: previousScopeUntil });
        else fs.rmSync(scope, { force: true });
      }
      throw err;
    } finally { await release(); }
  };
  const job = execute ? execute(run) : run(fetchPage);
  active.set(file, job);
  try { return await job; } finally { active.delete(file); }
}

export function resetLanhuQueues(projectDir: string): void {
  const prefix = lanhuSnapshots(projectDir) + path.sep;
  for (const key of activeQueues.keys()) if (key.startsWith(prefix)) activeQueues.delete(key);
}

export function lanhuCooldown(address: string): number {
  const { service, scope } = lanhuLimitFiles(address);
  return Math.max(deadline(service), deadline(scope), deadline(scope + '.catalog'));
}

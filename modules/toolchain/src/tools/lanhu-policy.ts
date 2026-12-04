import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import lockfile from 'proper-lockfile';
import { atomicJson } from '../../runtime/operation-history.mjs';

const minute = 60_000;
const cooldown = 10 * minute;
const hash = (text: string) => createHash('sha256').update(text).digest('hex');
type Snapshot = { at: number; text: string };
export type LanhuResult = { compactText: string; nextPullAt: number };
const active = new Map<string, Promise<LanhuResult>>();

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

export async function readLanhuSnapshot(projectDir: string, address: string, refresh: boolean,
  fetchPage: (started: () => void) => Promise<string>): Promise<LanhuResult> {
  const key = hash(new URL(address).href);
  const file = path.join(projectDir, 'lanhu-snapshots', key + '.json');
  const { shared, service, scope } = lanhuLimitFiles(address);
  const next = () => Math.max(deadline(scope), deadline(service));
  function local(nextPullAt: number, message = ''): LanhuResult {
    const snapshot = read<Snapshot>(file);
    const content = snapshot ? '[蓝湖本地快照 · 上次拉取 ' + new Date(snapshot.at).toISOString() + ']\n' + snapshot.text :
      '尚无这条蓝湖链接的本地快照。请明确说「拉取蓝湖原型」或点击「拉取最新」。';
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

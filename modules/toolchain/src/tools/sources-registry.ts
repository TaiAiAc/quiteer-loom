import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { z } from 'zod';
import type { ShadowWorkspace } from '../workspace/shadow-workspace.js';
import { currentTaskVersion, getTaskPacket, type VersionedAgentTaskPacket } from './task-packet.js';
import { currentHistoryCaller, projectContext, saveDocument } from '../../runtime/operation-history.mjs';
import { isPluginId, PluginError } from '@shadow/protocol';
import type { PluginRuntimeManager } from '@shadow/protocol';
import { runPluginProcess } from '../plugins/process.js';

import {
  cancelLanhuQueue,
  enqueueLanhuSelectedPages,
  getLanhuCatalogState,
  pullLanhuSelectedPages,
  readLanhuCachedPage,
  readLanhuSnapshot,
  requestsLanhuPull,
  retryFailedLanhuPages,
  syncLanhuCatalog,
  updateLanhuSelection,
} from './lanhu-policy.js';
import { documentUrl, relevance } from './document-reader.js';
import {
  documentSession,
  fetchLanhuPagesFromSource,
  readSourceDocument,
  syncLanhuCatalogFromSource,
  type LoginAction,
} from './document-session.js';

const execFileAsync = promisify(execFile);
export const SOURCE_PLUGIN_TIMEOUT_MS = 300_000;

export type ExternalSourceKind = 'feishu-table' | 'mastergo' | 'lanhu' | 'custom' | 'api-doc' | 'scenario';

export interface ConfiguredDataSource {
  /** 短别名，如 feishu-bugs / mastergo-ui / lanhu-prd */
  alias: string;
  /** 人类可读标签，如 "2.4.0 迭代 Bug 表" */
  label: string;
  kind: ExternalSourceKind;
  /** 对应的外部插件 ID（位于 ~/.config/quiteer-loom/plugins/<pluginId>/） */
  pluginId: string;
  /** 预先配置好的链接（飞书/蓝湖/MasterGo URL） */
  url: string;
  /** 真实业务迭代版本号（如 v2.4.0），与素材拉取批次 r1/r2/r3 严格分离 */
  releaseVersion: string;
  /** 可选自定义任务包 ID，默认使用 alias 大写 */
  taskId?: string;
  purpose?: string;
}

export function isDocumentSource(source: ConfiguredDataSource): boolean {
  return source.kind === 'api-doc' || source.kind === 'scenario' ||
    (source.kind === 'lanhu' && source.pluginId === 'quiteer-plugin-lanhu' && !resolvePluginDir(source.pluginId));
}

export async function manageDocumentLogin(workspace: ShadowWorkspace, alias: string, action: LoginAction) {
  const source = listConfiguredSources(workspace).find(s => s.alias === alias);
  if (!source || !isDocumentSource(source)) throw new Error('请选择当前项目已登记的文档来源。');
  return { compactText: await documentSession(workspace, source.url, action, source.kind === 'lanhu') };
}

export async function manageLanhuCatalog(
  workspace: ShadowWorkspace,
  params: {
    alias: string;
    action: 'get' | 'sync' | 'select' | 'pull' | 'refresh' | 'enqueue' | 'enqueue-refresh' | 'retry-failed' | 'cancel' | 'page';
    selectedUrls?: string[];
    pageUrl?: string;
  },
) {
  const source = listConfiguredSources(workspace).find(s => s.alias === params.alias);
  if (!source || source.kind !== 'lanhu') throw new Error('请选择当前项目已登记的蓝湖来源。');
  if (params.action === 'get') {
    const state = getLanhuCatalogState(workspace.paths.rootDir, source.url);
    const failedCount = state.queue?.failedPages?.length || state.catalog?.failedPages?.length || 0;
    const syncedCount = state.catalog?.pages.filter(p => Boolean(p.syncedAt)).length ?? 0;
    const compactText = state.queue?.running
      ? `正在队列拉取：${state.queue.completed} / ${state.queue.total} 页${state.queue.currentTitle ? `（${state.queue.currentTitle}）` : ''}…`
      : state.catalog
        ? (failedCount > 0
          ? `已同步 ${syncedCount} / ${state.catalog.pages.length} 页（${failedCount} 页待重试）。`
          : `已同步 ${state.catalog.pages.length} 个目录页。`)
        : '尚未同步蓝湖目录。';
    return { ...state, compactText };
  }
  if (params.action === 'sync') {
    const saved = await syncLanhuCatalog(workspace.paths.rootDir, source.url, () => syncLanhuCatalogFromSource(workspace, source.url));
    return { ...saved, queue: null, compactText: `已同步蓝湖目录，共 ${saved.catalog.pages.length} 个页面。` };
  }
  if (params.action === 'select') {
    const saved = updateLanhuSelection(workspace.paths.rootDir, source.url, params.selectedUrls ?? []);
    return { ...saved, queue: null, compactText: `已保存勾选 ${saved.catalog.selectedUrls.length} 个页面。` };
  }
  if (params.action === 'cancel') {
    const state = cancelLanhuQueue(workspace.paths.rootDir, source.url);
    return { ...state, compactText: '已请求停止拉取队列，已保存已完成页面。' };
  }
  if (params.action === 'page') {
    if (!params.pageUrl) throw new Error('请指定要查看的蓝湖页面地址。');
    const page = readLanhuCachedPage(workspace.paths.rootDir, source.url, params.pageUrl);
    return { page, compactText: page ? page.body : '该页面尚未拉取到本地。' };
  }
  const runBatch = async (
    targets: Array<{ title: string; url: string }>,
    started: () => void,
    onPage: (page: { title: string; url: string; body: string; at: number }) => void,
    shouldAbort: () => boolean,
  ) => {
    const fetched = await fetchLanhuPagesFromSource(
      workspace,
      source.url,
      targets,
      started,
      item => onPage({ ...item, at: Date.now() }),
      shouldAbort,
    );
    return fetched.map(item => ({ ...item, at: Date.now() }));
  };
  if (params.action === 'enqueue' || params.action === 'enqueue-refresh') {
    const res = enqueueLanhuSelectedPages(workspace.paths.rootDir, source.url, params.selectedUrls ?? [], runBatch, { skipCached: !['refresh', 'enqueue-refresh'].includes(params.action) });
    return {
      ...res,
      compactText: res.message || `已加入串行队列（${res.queue.total} 页），将自动控频逐页拉取…`,
    };
  }
  if (params.action === 'retry-failed') {
    const res = retryFailedLanhuPages(workspace.paths.rootDir, source.url, runBatch, params.selectedUrls);
    return {
      ...res,
      compactText: res.message || `已将 ${res.queue.total} 个失败页面重新加入串行队列…`,
    };
  }
  if (params.action === 'pull' || params.action === 'refresh') {
    const result = await pullLanhuSelectedPages(workspace.paths.rootDir, source.url, params.selectedUrls ?? [], runBatch, { skipCached: !['refresh', 'enqueue-refresh'].includes(params.action) });
    return {
      ...result,
      compactText: result.message || `已拉取并保存 ${result.pulledCount} 个页面。`,
    };
  }
  throw new Error('未知的蓝湖目录操作。');
}

export function resolveSource(sources: ConfiguredDataSource[], query: string): ConfiguredDataSource {
  const q = query.trim().toLowerCase();
  if (!q) throw new Error('请指定要查询的来源或用途。');
  const urls = query.match(/https?:\/\/[^\s<>"，。！？）】]+/gi);
  if (urls) {
    const registered = new Set<ConfiguredDataSource>();
    for (let token of urls) {
      while (token) {
        const href = URL.canParse(token) ? new URL(token).href : undefined;
        const exact = href && sources.filter(s => URL.canParse(s.url) && new URL(s.url).href === href);
        if (exact && exact.length) {
          exact.forEach(s => registered.add(s));
          break;
        }
        if (!/[?.!]$/.test(token)) break;
        token = token.slice(0, -1);
      }
    }
    if (registered.size === 1) return [...registered][0];
    if (!registered.size) throw new Error('该链接未登记到当前项目，请检查工作区来源。');
    throw new Error('请按别名选择要读取的链接：' + [...registered].map(s => s.alias).join(', '));
  }
  const exact = sources.find(s => s.alias.toLowerCase() === q);
  if (exact) return exact;
  const ids = sources.filter(s => s.taskId?.toLowerCase() === q);
  if (ids.length === 1) return ids[0];
  if (ids.length > 1) throw new Error('该任务编号对应多个来源，请按别名选择：' + ids.map(s => s.alias).join('、'));
  const named = sources.filter(s => s.label.toLowerCase() === q);
  if (named.length === 1) return named[0];
  if (/^(?:请|帮我)?(?:查一下|看看?|读一下|刷新)?(?:我给的|项目的|已登记的|配置的|这个)?链接[？?。！!]*$/.test(q)) {
    if (sources.length === 1) return sources[0];
    throw new Error(sources.length ? '请确认要查哪份来源：' + sources.map(s => s.alias).join('、') : '当前项目尚未登记链接。');
  }
  const kinds: [ExternalSourceKind, RegExp][] = [
    ['api-doc', /接口文档|接口|参数|要传什么|api-doc|\b(?:api|openapi|swagger)\b/i],
    ['scenario', /自定义场景|场景|scenario/i],
    ['feishu-table', /飞书|feishu|多维表格|bug\s*表|缺陷表/i], ['lanhu', /蓝湖|lanhu|原型(?:图|文档)?|\bprd\b|设计稿/i], ['mastergo', /mastergo|原型图|设计稿/i],
  ];
  const vendorQuery = /蓝湖|lanhu|mastergo/i.test(q) ? q.replace(/原型(?:图|文档)?|\bprd\b|设计稿/gi, '') : q;
  const hinted = kinds.filter(([, keyword]) => keyword.test(vendorQuery)).map(([kind]) => kind);
  const topic = q.replace(/接口文档|接口|参数|自定义场景|场景|api-doc|\b(?:api|openapi|swagger)\b|查一下|查询|需要|哪些|要传什么/gi, ' ').trim();
  const candidates = sources.map(source => {
    const name = [source.alias, source.label, source.purpose || ''].join(' ').toLowerCase();
    if (hinted.length && !hinted.includes(source.kind)) return { source, score: 0 };
    const score = relevance(topic, name) +
      (topic && name.includes(topic) ? 10 : 0) + (hinted.includes(source.kind) || source.kind === q ? 1 : 0);
    return { source, score };
  }).filter(c => c.score > 0).sort((a, b) => b.score - a.score);
  if (!candidates.length) throw new Error('未找到匹配的来源。当前项目可用别名：' + (sources.map(s => s.alias).join(', ') || '暂无'));
  const best = candidates.filter(c => c.score === candidates[0].score);
  if (best.length > 1) throw new Error('请确认要查哪份来源：' + best.map(c => c.source.label + ' (' + c.source.alias + ')').join('、'));
  return best[0].source;
}

export function resolvePluginDir(pluginId: string): string | null {
  if (!isPluginId(pluginId)) return null;
  const shortAlias = pluginId.replace(/^quiteer-plugin-/, '');
  const thisDir = path.dirname(fileURLToPath(import.meta.url));
  const builtin = [
    path.resolve(thisDir, '../../../../plugins', pluginId),
    path.resolve(thisDir, '../../../../plugins', shortAlias),
    path.resolve(thisDir, '../../../plugins', pluginId),
    path.resolve(thisDir, '../../../plugins', shortAlias),
  ];
  const external = path.join(os.homedir(), '.config', 'quiteer-loom', 'plugins', pluginId);
  const candidates = pluginId === 'quiteer-plugin-feishu-tables' ? [...builtin, external] : [external, ...builtin];
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'plugin.json'))) {
      return dir;
    }
  }
  return null;
}

function sourcesFilePath(workspace: ShadowWorkspace): string {
  return path.join(workspace.paths.rootDir, 'sources.json');
}

export function listConfiguredSources(workspace: ShadowWorkspace): ConfiguredDataSource[] {
  const file = sourcesFilePath(workspace);
  if (!fs.existsSync(file)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!Array.isArray(parsed)) throw new Error('来源列表格式无效。');
    return parsed as ConfiguredDataSource[];
  } catch (error) {
    throw new Error('读取工作区来源失败，请检查本地存储。', { cause: error });
  }
}

export function saveConfiguredSource(
  workspace: ShadowWorkspace,
  input: ConfiguredDataSource & { previousAlias?: string; caller?: string },
): ConfiguredDataSource[] {
  const { previousAlias, caller: _caller, ...source } = input;
  if (isDocumentSource(source)) documentUrl(source.url);
  workspace.ensureInitialized();
  const before = listConfiguredSources(workspace);
  if (previousAlias && previousAlias !== source.alias.trim() && before.some(s => s.alias === source.alias.trim())) throw new Error('此链接别名已被使用。');
  const list = before.filter((s) => s.alias !== (previousAlias || source.alias.trim()));
  list.push({
    ...source,
    alias: source.alias.trim(),
    label: source.label.trim() || source.alias.trim(),
    url: source.url.trim(),
    releaseVersion: source.releaseVersion.trim() || 'unassigned',
    taskId: (source.taskId || source.alias).toUpperCase().replace(/[^A-Z0-9_-]/g, '-'),
  });
  return saveDocument(projectContext(workspace.paths.projectRoot, path.dirname(workspace.paths.rootDir)), 'sources', before, list, '保存工作区链接', source.alias);
}

export function deleteConfiguredSource(
  workspace: ShadowWorkspace,
  alias: string,
): ConfiguredDataSource[] {
  const before = listConfiguredSources(workspace);
  const list = before.filter((s) => s.alias !== alias);
  return saveDocument(projectContext(workspace.paths.projectRoot, path.dirname(workspace.paths.rootDir)), 'sources', before, list, '删除工作区链接', alias);
}

export function formatSourcesCompact(sources: ConfiguredDataSource[]): string {
  if (sources.length === 0) {
    return 'No pre-configured data sources for this project. Register links in the workspace first.';
  }
  const lines = ['# Registered project links · 每次相关提问都调用 pull_source（CLI: shadow-check pull），引用本次读取结果。'];
  if (sources.some(s => s.kind === 'lanhu')) lines.push('Lanhu: ordinary questions use the saved snapshot. Forward the original question unchanged; only explicitly requested pulls contact Lanhu.');
  if (sources.some(s => s.kind === 'api-doc' || s.kind === 'scenario')) lines.push('For API or scenario questions use pull_source with the question or matching alias. Cite the returned section URL.');
  for (const s of sources) {
    lines.push(`- ${s.alias} [${s.kind}] (${s.releaseVersion}) — ${s.label}${s.purpose ? " · " + s.purpose : ""}`);
  }
  return lines.join('\n');
}

export function selectLiveSource(sources: ConfiguredDataSource[], query: string,
  options: { taskLookup?: boolean; feishuOnly?: boolean } = {}): ConfiguredDataSource {
  const lookup = query.trim().toLowerCase();
  const candidates = options.taskLookup
    ? sources.filter(s => s.taskId?.toLowerCase() === lookup || s.alias.toLowerCase() === lookup)
    : sources;
  if (options.taskLookup && candidates.length !== 1) {
    throw new Error(candidates.length ? '任务编号与多个来源关联，请在 pull_source 中选择登记的别名。'
      : '该任务没有关联当前项目的登记链接。请检查 list_sources 或登记来源后重试。');
  }
  const matched = resolveSource(candidates, query);
  if (options.feishuOnly && matched.pluginId !== 'quiteer-plugin-feishu-tables') throw new Error('请选择已登记的飞书表格或知识库文档。');
  return matched;
}

/**
 * 供 Codex / 反重力直接按别名或自然语言关键词（如 "飞书" / "bug" / "mastergo" / "蓝湖"）
 * 触发已安装的外部插件拉取，并立即返回最新落盘的 Agent 友好任务包。
 */
export async function pullConfiguredSource(
  workspace: ShadowWorkspace,
  query: string,
  question?: string,
  live?: { feishuOnly?: boolean; taskLookup?: boolean },
  refresh = false,
  runtime?: PluginRuntimeManager,
): Promise<{
  source: ConfiguredDataSource;
  packet: VersionedAgentTaskPacket | null;
  nextPullAt?: number;
  pluginStdout: string;
  compactText: string;
}> {
  const sources = listConfiguredSources(workspace);
  const matched = selectLiveSource(sources, query, live);
  if (matched.kind === 'lanhu') {
    const intent = question ?? (query === matched.alias || query === matched.taskId ? '' : query);
    const explicit = !live?.taskLookup && (refresh || requestsLanhuPull(intent));
    const result = await readLanhuSnapshot(workspace.paths.rootDir, matched.url, explicit, async started => {
      if (isDocumentSource(matched)) return readSourceDocument(workspace, matched.url, question || query, true, started);
      return (await pullPlugin(workspace, matched, true, started, runtime)).compactText;
    }, intent);
    return { source: matched, packet: null, pluginStdout: '', ...result };
  }
  const verified = (body: string) => live ? '[本次读取 ' + new Date().toISOString() + ' · ' + matched.alias + ']\n' + body : body;
  if (isDocumentSource(matched)) {
    const compactText = await readSourceDocument(workspace, matched.url, question || query);
    return { source: matched, packet: null, pluginStdout: '', compactText: verified(compactText) };
  }

  const result = await pullPlugin(workspace, matched, Boolean(live), undefined, runtime);
  return { ...result, compactText: verified(result.compactText) };
}

async function pullPlugin(workspace: ShadowWorkspace, matched: ConfiguredDataSource, live: boolean, started?: () => void, runtime?: PluginRuntimeManager) {
  const pluginDir = resolvePluginDir(matched.pluginId);
  if (!pluginDir) {
    throw new Error(
      `数据源 "${matched.alias}" 依赖插件 ${matched.pluginId}，未在内置 plugins 或 ~/.config/quiteer-loom/plugins/ 中找到它。`,
    );
  }
  const manifestPath = path.join(pluginDir, 'plugin.json');

  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as { entry?: string };
  const entryPath = path.resolve(pluginDir, manifest.entry || './src/cli.mjs');
  const taskId = matched.taskId || matched.alias.toUpperCase();

  const previousVersion = live ? currentTaskVersion(workspace, taskId) : 0;
  const requestId = live ? randomUUID() : undefined;
  const args = [
    'pull', '--url', matched.url, '--project', workspace.paths.projectRoot,
    '--release', matched.releaseVersion, '--task-id', taskId, '--title', matched.label,
  ];
  const env = { QUITEER_PULL_REQUEST_ID: requestId, QUITEER_HISTORY_CALLER: currentHistoryCaller(),
    SHADOW_TOOLCHAIN_CACHE_DIR: path.dirname(workspace.paths.rootDir) };
  const parsed = (stdout: string) => {
    let revision: number | undefined;
    if (live) {
      // Bind the result to this invocation even when two processes pull the same task concurrently.
      let receipt;
      try { receipt = JSON.parse(stdout.trim()); } catch { /* Older plugins only print a status line. */ }
      if (receipt?.requestId !== requestId || receipt?.taskId !== taskId || !Number.isSafeInteger(receipt?.version) || receipt.version <= previousVersion) {
        throw new Error('插件未返回本次拉取的有效回执，无法核实最新内容。请更新来源插件。');
      }
      revision = receipt.version;
    }
    const packet = getTaskPacket(workspace, taskId, revision);
    if (live && !packet) throw new Error('找不到本次拉取生成的版本，请重试。');
    return {
      source: matched, packet, pluginStdout: stdout.trim(),
      compactText: packet?.compactText ?? `OK: pulled ${matched.alias}\n${stdout.trim()}`,
    };
  };
  if (runtime?.has(matched.pluginId)) {
    return runtime.execute(matched.pluginId, 'pull_source', currentHistoryCaller(), async ctx => {
      started?.();
      return parsed(await runPluginProcess(entryPath, args, ctx, { env, expectedFailurePrefix: '[feishu-tables]' }));
    });
  }
  started?.();
  return parsed((await execFileAsync(process.execPath, [entryPath, ...args], {
    timeout: SOURCE_PLUGIN_TIMEOUT_MS, windowsHide: true, env: { ...process.env, ...env },
  })).stdout);
}


const reportRecord = z.object({
  recordId: z.string().min(1).describe('Target record_id from the pulled task packet.'),
  status: z.string().optional().describe('New status value, e.g. 复测.'),
  note: z.string().optional().describe('Short fix summary or remarks.'),
});
export const reportBackParams = z.object({
  query: z.string().trim().min(1).describe('Configured source alias or keyword.'),
  ...reportRecord.partial().shape,
  records: z.array(reportRecord).min(1).max(500).optional().describe('Bitable batch. Supply records instead of top-level recordId, status and note.'),
  statusField: z.string().optional().describe('Status column name (default: 状态).'),
  noteField: z.string().optional().describe('Note column name (default: 备注).'),
});
export type ReportBackInput = z.infer<typeof reportBackParams>;

function feishuReportFailure(stderr: string): string | undefined {
  const line = stderr.trimEnd().split(/\r?\n/).at(-1)!
    .replace(/。请先核对原表再重试。$/, '');
  if (line === '[feishu-tables] 飞书知识库文档目前仅支持读取和归档，不支持修改或回填记录。') {
    return '飞书知识库文档仅支持读取和归档。';
  }
  const apiFailure = /^\[feishu-tables\] (飞书 API[^\d\r\n]{0,15}\d{3,12}[)）：:\s]+[A-Za-z][A-Za-z0-9_]{0,60})$/.exec(line);
  if (apiFailure) return apiFailure[1];
  const missing = /^\[feishu-tables\] 飞书回执缺少记录 ([A-Za-z0-9_-]+(?:, [A-Za-z0-9_-]+){0,29})$/.exec(line);
  if (missing) return '飞书回执缺少记录 ' + missing[1] + '，请先核对原表再重试。';
}

/**
 * 供 Codex / 反重力在修复完成后通过预配置数据源回填外部表格状态与备注（全程凭据隔离 + 驾驶舱留痕）
 */
export async function reportBackConfiguredSource(
  workspace: ShadowWorkspace,
  input: ReportBackInput,
  runtime?: PluginRuntimeManager,
): Promise<{ source: ConfiguredDataSource; compactText: string }> {
  const { records, recordId, status, note } = input;
  if (records && [recordId, status, note].some(value => value !== undefined)) {
    throw new Error('请单独使用 records 批量回填，或使用 recordId 单条回填。');
  }
  const updates = records ?? [input];
  if (updates.some(row => !row.recordId || !(row.status || row.note))) throw new Error('每条回填需要 recordId 及 status 或 note。');
  if (new Set(updates.map(row => row.recordId)).size !== updates.length) throw new Error('批量回填中存在重复的 recordId。');
  const sources = listConfiguredSources(workspace);
  const q = input.query.trim().toLowerCase();
  const matched =
    sources.find((s) => s.alias.toLowerCase() === q) ??
    sources.find(
      (s) =>
        s.label.toLowerCase().includes(q) ||
        s.kind.toLowerCase().includes(q) ||
        s.alias.toLowerCase().includes(q),
    );

  if (!matched) {
    throw new Error(`未找到匹配 "${input.query}" 的预配置数据源`);
  }

  if (isDocumentSource(matched)) throw new Error('文档来源仅支持读取。');
  const pluginDir = resolvePluginDir(matched.pluginId);
  if (!pluginDir) throw new Error(`未找到外部插件 ${matched.pluginId}`);
  const manifestPath = path.join(pluginDir, 'plugin.json');

  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as { entry?: string; capabilities?: { reportBackBatch?: boolean } };
  if (records && !manifest.capabilities?.reportBackBatch) throw new Error('当前来源插件不支持批量回填。');
  const entryPath = path.resolve(pluginDir, manifest.entry || './src/cli.mjs');

  const args = [entryPath, 'report-back', '--project', workspace.paths.projectRoot, '--url', matched.url];
  if (records) args.push('--input', '-');
  if (recordId) args.push('--record-id', recordId);
  if (status) args.push('--status', status);
  if (note) args.push('--note', note);
  if (input.statusField) args.push('--status-field', input.statusField);
  if (input.noteField) args.push('--note-field', input.noteField);

  const verify = (stdout: string) => {
    if (records) {
      let ids: unknown;
      try { ids = JSON.parse(stdout).recordIds; } catch { /* An old or interrupted plugin may not produce a receipt. */ }
      const confirmed = new Set(Array.isArray(ids) ? ids : []);
      const missing = records.filter(row => !confirmed.has(row.recordId));
      if (missing.length) throw new Error('批量回填缺少回执，请先核对记录 ' + missing.map(row => row.recordId).join(', '));
      return { source: matched, compactText: `OK: 已回填 ${records.length} 条记录 (${records.map(row => row.recordId).join(', ')})` };
    }
    return { source: matched, compactText: stdout.trim() || `OK: reported back ${input.recordId} on ${matched.alias}` };
  };
  const options = {
    env: {
      QUITEER_HISTORY_CALLER: currentHistoryCaller(),
      SHADOW_TOOLCHAIN_CACHE_DIR: path.dirname(workspace.paths.rootDir),
    },
    input: records ? JSON.stringify({ records }) : undefined,
  };
  if (runtime?.has(matched.pluginId)) {
    let reported: string | undefined;
    try {
      return await runtime.execute(matched.pluginId, 'report_back_source', currentHistoryCaller(), async ctx =>
        verify(await runPluginProcess(entryPath, args.slice(1), ctx, {
          ...options, expectedFailurePrefix: '[feishu-tables]',
          reportFailure: stderr => { reported = feishuReportFailure(stderr); return reported; },
        })));
    } catch (error) {
      if (error instanceof PluginError && ['PLUGIN_TIMEOUT', 'PLUGIN_PROCESS_EXIT', 'PLUGIN_CALL_FAILED'].includes(error.code)) {
        throw new PluginError(error.code, reported ?? '回填未确认，请先核对原表再重试。');
      }
      throw error;
    }
  }
  const execution = execFileAsync(process.execPath, args, { timeout: SOURCE_PLUGIN_TIMEOUT_MS, windowsHide: true,
    env: { ...process.env, ...options.env } });
  if (records) {
    execution.child.stdin?.on('error', () => {}); // Early plugin exit is reported by execFile.
    execution.child.stdin?.end(options.input);
  }
  let stdout: string;
  try {
    ({ stdout } = await execution);
  } catch (error) {
    const failure = error as { killed?: boolean; stderr?: string; code?: string | number };
    if (failure.killed) throw new Error('回填插件未在等待期限内返回。回填结果未知，请先核对原表再重试。', { cause: error });
    // execFile's message also contains the full command, including the URL and note.
    throw new Error(failure.stderr?.trim() || `回填插件执行失败（${failure.code ?? 'unknown'}）。请核对原表。`, { cause: error });
  }
  return verify(stdout);
}

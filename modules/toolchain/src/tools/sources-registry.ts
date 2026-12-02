import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { ShadowWorkspace } from '../workspace/shadow-workspace.js';
import { getTaskPacket, type VersionedAgentTaskPacket } from './task-packet.js';
import { currentHistoryCaller, projectContext, saveDocument } from '../../runtime/operation-history.mjs';

import { documentUrl, relevance } from './document-reader.js';
import { documentSession, readSourceDocument, type LoginAction } from './document-session.js';

const execFileAsync = promisify(execFile);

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
  return source.kind === 'api-doc' || source.kind === 'scenario';
}

export async function manageDocumentLogin(workspace: ShadowWorkspace, alias: string, action: LoginAction) {
  const source = listConfiguredSources(workspace).find(s => s.alias === alias);
  if (!source || !isDocumentSource(source)) throw new Error('请选择当前项目已登记的文档来源。');
  return { compactText: await documentSession(workspace, source.url, action) };
}

function resolveSource(sources: ConfiguredDataSource[], query: string): ConfiguredDataSource {
  const q = query.trim().toLowerCase();
  if (!q) throw new Error('请指定要查询的来源或用途。');
  const exact = sources.find(s => s.alias.toLowerCase() === q);
  if (exact) return exact;
  const kinds: [ExternalSourceKind, RegExp][] = [
    ['api-doc', /接口文档|接口|参数|要传什么|api-doc|\b(?:api|openapi|swagger)\b/i],
    ['scenario', /自定义场景|场景|scenario/i],
    ['feishu-table', /飞书|feishu/i], ['lanhu', /蓝湖|lanhu/i], ['mastergo', /mastergo/i],
  ];
  const hinted = kinds.filter(([, keyword]) => keyword.test(q)).map(([kind]) => kind);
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
  const lines = ['# Pre-configured Data Sources (use `shadow-check pull <alias>`)'];
  if (sources.some(isDocumentSource)) lines.push('For API or scenario questions use pull_source with the question or matching alias. Cite the returned section URL.');
  for (const s of sources) {
    lines.push(`- ${s.alias} [${s.kind}] (${s.releaseVersion}) — ${s.label}${s.purpose ? " · " + s.purpose : ""}`);
  }
  return lines.join('\n');
}

/**
 * 供 Codex / 反重力直接按别名或自然语言关键词（如 "飞书" / "bug" / "mastergo" / "蓝湖"）
 * 触发已安装的外部插件拉取，并立即返回最新落盘的 Agent 友好任务包。
 */
export async function pullConfiguredSource(
  workspace: ShadowWorkspace,
  query: string,
  question?: string,
): Promise<{
  source: ConfiguredDataSource;
  packet: VersionedAgentTaskPacket | null;
  pluginStdout: string;
  compactText: string;
}> {
  const sources = listConfiguredSources(workspace);
  const matched = resolveSource(sources, query);
  if (isDocumentSource(matched)) {
    const compactText = await readSourceDocument(workspace, matched.url, question || query);
    return { source: matched, packet: null, pluginStdout: '', compactText };
  }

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

  const { stdout } = await execFileAsync(
    process.execPath,
    [
      entryPath,
      'pull',
      '--url',
      matched.url,
      '--project',
      workspace.paths.projectRoot,
      '--release',
      matched.releaseVersion,
      '--task-id',
      taskId,
      '--title',
      matched.label,
    ],
    { timeout: 300_000, windowsHide: true, env: { ...process.env, QUITEER_HISTORY_CALLER: currentHistoryCaller(), SHADOW_TOOLCHAIN_CACHE_DIR: path.dirname(workspace.paths.rootDir) } },
  );

  const packet = getTaskPacket(workspace, taskId);
  const compactText = packet
    ? packet.compactText
    : `OK: pulled ${matched.alias}\n${stdout.trim()}`;

  return {
    source: matched,
    packet,
    pluginStdout: stdout.trim(),
    compactText,
  };
}


export interface ReportBackInput {
  query: string;
  recordId: string;
  status?: string;
  note?: string;
  statusField?: string;
  noteField?: string;
}

/**
 * 供 Codex / 反重力在修复完成后通过预配置数据源回填外部表格状态与备注（全程凭据隔离 + 驾驶舱留痕）
 */
export async function reportBackConfiguredSource(
  workspace: ShadowWorkspace,
  input: ReportBackInput,
): Promise<{ source: ConfiguredDataSource; compactText: string }> {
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

  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as { entry?: string };
  const entryPath = path.resolve(pluginDir, manifest.entry || './src/cli.mjs');

  const args = [entryPath, 'report-back', '--project', workspace.paths.projectRoot, '--url', matched.url, '--record-id', input.recordId];
  if (input.status) args.push('--status', input.status);
  if (input.note) args.push('--note', input.note);
  if (input.statusField) args.push('--status-field', input.statusField);
  if (input.noteField) args.push('--note-field', input.noteField);

  const { stdout } = await execFileAsync(process.execPath, args, { timeout: 300_000, windowsHide: true,
    env: { ...process.env, QUITEER_HISTORY_CALLER: currentHistoryCaller(), SHADOW_TOOLCHAIN_CACHE_DIR: path.dirname(workspace.paths.rootDir) } });
  return {
    source: matched,
    compactText: stdout.trim() || `OK: reported back ${input.recordId} on ${matched.alias}`,
  };
}

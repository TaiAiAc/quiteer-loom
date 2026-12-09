import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readSecrets, requestTenantAccessToken, resolveAccessToken, resolveUserAccessToken } from './auth.mjs';
import { getLarkCliStatus, larkRequest, runLarkCli } from './lark-cli-adapter.mjs';

import { tenantCredentials, workspaceCredentials } from './runtime.mjs';

function identifier(value) {
  if (typeof value !== 'string' || !/^[\w-]+$/.test(value)) throw new Error('飞书链接或记录标识无效。');
  return value;
}

export async function createTableRequest({ config, signal, cachePath } = {}) {
  const auth = workspaceCredentials(config);
  const run = (args, options) => runLarkCli(args, { cwd: cachePath, ...options, signal });
  const cli = (method, route, options) => larkRequest(method, route, options, run);
  if (auth.mode === 'lark-cli' || (auth.mode === 'auto' && (await getLarkCliStatus(run)).loggedIn)) {
    return Object.assign(cli, { cachePath });
  }
  let token;
  if (auth.mode === 'auto') token = await resolveAccessToken();
  else if (auth.mode === 'oauth') token = auth.userToken || await resolveUserAccessToken();
  else if (auth.mode === 'self-built') {
    const { appId, appSecret } = tenantCredentials(auth, readSecrets());
    if (!appId || !appSecret) throw new Error('请填写飞书应用的 App ID 与 App Secret。');
    token = (await requestTenantAccessToken({ appId, appSecret }, { signal })).tenant_access_token;
  } else throw new Error('飞书授权模式无效。');

  const request = async (method, apiPath, { params, body, output, cwd, maxBytes } = {}) => {
    const url = new URL(apiPath, 'https://open.feishu.cn');
    if (params) url.search = new URLSearchParams(params);
    const timeout = AbortSignal.timeout(60_000);
    const response = await fetch(url, { method, redirect: 'error', signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body) });
    if (!response.ok) throw new Error(`飞书 API 返回错误（HTTP ${response.status}）。`);
    if (output && !response.headers.get('content-type')?.includes('application/json')) {
      if (maxBytes !== undefined) {
        const chunks = [];
        let bytes = 0;
        for await (const chunk of response.body) {
          bytes += chunk.length;
          if (bytes > maxBytes) throw new Error('附件超过预览大小上限。');
          chunks.push(chunk);
        }
        fs.writeFileSync(path.join(cwd, output), Buffer.concat(chunks, bytes));
      } else {
        fs.writeFileSync(path.join(cwd, output), Buffer.from(await response.arrayBuffer()));
      }
      return;
    }
    const result = await response.json();
    if (result.code !== 0) throw new Error(`飞书 API 返回错误（${result.code}）：${result.msg || '请求失败'}`);
    return result.data;
  };
  return Object.assign(request, { cachePath });
}

export async function resolveTable(request, rawUrl) {
  const url = new URL(rawUrl);
  const match = /^\/(?:[^/]+\/)?(base|sheets|wiki|docx|docs)\/([\w-]+)\/?$/.exec(url.pathname);
  if (url.protocol !== 'https:' || !/(^|\.)(feishu\.cn|larksuite\.com|larkoffice\.com)$/.test(url.hostname) || !match) {
    throw new Error('请粘贴飞书多维表格、电子表格、云文档或知识库页面的分享链接。');
  }
  let [, kind, token] = match;
  let wikiToken = null;
  let wikiTitle = '';
  let spaceId = null;
  let hasChild = false;
  if (kind === 'wiki') {
    wikiToken = token;
    const { node } = await request('GET', '/open-apis/wiki/v2/spaces/get_node', { params: { token } });
    kind = node?.obj_type;
    token = identifier(node?.obj_token);
    wikiTitle = typeof node?.title === 'string' ? node.title.trim() : '';
    spaceId = node?.space_id || null;
    hasChild = Boolean(node?.has_child);
  }
  if (kind === 'base' || kind === 'bitable') {
    const base = `/open-apis/bitable/v1/apps/${token}/tables`;
    const tables = url.searchParams.get('table') ? [] : (await request('GET', base)).items;
    const id = identifier(url.searchParams.get('table') || tables?.[0]?.table_id);
    return { kind: 'bitable', token, id, api: `${base}/${id}`, view: url.searchParams.get('view'), title: tables?.[0]?.name || wikiTitle || id };
  }
  if (kind === 'sheets' || kind === 'sheet') {
    const { sheets } = await request('GET', `/open-apis/sheets/v3/spreadsheets/${token}/sheets/query`);
    const id = url.searchParams.get('sheet');
    const sheet = id ? sheets?.find(s => s.sheet_id === id) : sheets?.[0];
    if (!sheet) throw new Error('找不到链接指定的工作表，请检查链接后重试。');
    return { kind: 'sheets', token, id: identifier(sheet.sheet_id), title: sheet.title || wikiTitle,
      grid: sheet.grid_properties, api: `/open-apis/sheets/v2/spreadsheets/${token}` };
  }
  if (kind === 'docx' || kind === 'doc' || kind === 'docs') {
    const docKind = kind === 'docx' ? 'docx' : 'doc';
    const id = identifier(token);
    return {
      kind: docKind,
      token: id,
      id,
      title: wikiTitle,
      wikiToken,
      spaceId,
      hasChild,
      origin: url.origin,
      api: docKind === 'docx' ? `/open-apis/docx/v1/documents/${id}` : `/open-apis/doc/v2/${id}`,
    };
  }
  throw new Error(`暂不支持读取此类型的飞书知识库节点（${kind || 'unknown'}）。`);
}

async function listItems(request, api, params = {}) {
  const items = [];
  const seen = new Set();
  let page = '';
  do {
    const data = await request('GET', api, { params: { ...params, page_size: '100', ...(page && { page_token: page }) } });
    if (data && data.items == null && data.has_more === false) break;
    if (!Array.isArray(data?.items)) throw new Error('飞书返回的数据格式异常，请重新拉取。');
    items.push(...data.items);
    if (!data.has_more) break;
    page = data.page_token;
    if (!page || seen.has(page)) throw new Error('飞书分页中断，请重试。');
    seen.add(page);
  } while (page);
  return items;
}

function colName(index) {
  let name = '';
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + (n - 1) % 26) + name;
  return name;
}

const valuePresent = value => value != null && value !== '';
const fieldKinds = new Map([[1, 'text'], [2, 'number'], [3, 'select'], [4, 'multi'], [5, 'date'], [7, 'checkbox']]);

async function sheetValues(request, table, range) {
  const suffix = range ? `${table.id}!${range}` : table.id;
  return (await request('GET', `${table.api}/values/${encodeURIComponent(suffix)}`)).valueRange?.values ?? [];
}

function rowStamp(table, id, headers, row) {
  return createHash('sha256').update(JSON.stringify([table.token, table.id, id, headers, row])).digest('hex');
}

const MAX_INLINE_TEXT_ATTACHMENT_BYTES = 256 * 1024;
const TEXT_ATTACHMENT_EXTS = /\.(?:md|markdown|txt|json|ya?ml|xml|csv)$/i;
const TEXT_ATTACHMENT_MIMES = /^(?:text\/|application\/(?:json|xml|yaml|x-yaml)$)/i;

function parseTagAttrs(tag) {
  const attrs = Object.create(null);
  for (const match of tag.matchAll(/([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
    attrs[match[1].toLowerCase()] = match[2] ?? match[3] ?? '';
  }
  return attrs;
}

function extractDocumentAttachments(markdown) {
  const attachments = [];
  const seen = new Set();
  for (const match of String(markdown || '').matchAll(/<(source|image)\b([^>]*?)\/?>(?:<\/\1>)?/gi)) {
    const tagKind = match[1].toLowerCase() === 'image' ? 'image' : 'file';
    const attrs = parseTagAttrs(match[2]);
    const fileToken = attrs.token;
    if (typeof fileToken !== 'string' || !/^[\w-]+$/.test(fileToken) || seen.has(fileToken)) continue;
    seen.add(fileToken);
    const size = attrs.size ? Number(attrs.size) : undefined;
    attachments.push({
      fileToken,
      filename: attrs.name || `${fileToken}.${tagKind === 'image' ? 'png' : 'bin'}`,
      mime: attrs.mime || undefined,
      size: Number.isFinite(size) ? size : undefined,
      kind: tagKind,
    });
  }
  return attachments;
}

function shouldInlineTextAttachment(att) {
  if (att.kind !== 'file') return false;
  if (att.size && att.size > MAX_INLINE_TEXT_ATTACHMENT_BYTES) return false;
  return Boolean((att.mime && TEXT_ATTACHMENT_MIMES.test(att.mime)) || TEXT_ATTACHMENT_EXTS.test(att.filename));
}

function deriveDocTitle(docTitle, content, fallbackId) {
  if (docTitle) return docTitle;
  const heading = /^#\s+(.+)$/m.exec(content);
  if (heading?.[1]?.trim()) return heading[1].trim().slice(0, 80);
  const firstLine = String(content || '').split(/\r?\n/).map(line => line.trim()).find(Boolean);
  return firstLine ? firstLine.slice(0, 80) : fallbackId;
}

export async function readDocument(request, doc) {
  let content;
  let resolvedTitle = doc.title || '';
  try {
    const targetToken = identifier(doc.wikiToken || doc.token);
    const fetched = await request('POST', `/open-apis/docs_ai/v1/documents/${targetToken}/fetch`, {
      body: {
        export_option: { export_block_id: false, export_cite_extra_data: false, export_style_attrs: false },
        format: 'markdown',
      },
    });
    const md = fetched?.document?.content ?? fetched?.content;
    if (typeof md === 'string' && !fetched?.has_more && !fetched?.document?.has_more) content = md;
  } catch {
    // Fall back to official docx/doc raw_content when docs_ai is unavailable.
  }

  if (content === undefined) {
    const raw = await request('GET', `${doc.api}/raw_content`);
    if (typeof raw?.content !== 'string') throw new Error('飞书返回的文档缺少正文字段，请检查授权后重试。');
    content = raw.content;
    if (doc.kind === 'docx' && !resolvedTitle) {
      try {
        const meta = await request('GET', doc.api);
        if (typeof meta?.document?.title === 'string') resolvedTitle = meta.document.title.trim();
      } catch {
        // The title is optional when the document body is available.
      }
    }
  }

  const attachments = extractDocumentAttachments(content);
  let finalContent = String(content || '');
  for (const att of attachments) {
    if (!shouldInlineTextAttachment(att)) continue;
    try {
      const buf = await downloadMedia(request, att, MAX_INLINE_TEXT_ATTACHMENT_BYTES);
      if (!buf || buf.length === 0 || buf.length > MAX_INLINE_TEXT_ATTACHMENT_BYTES || buf.includes(0)) continue;
      const text = buf.toString('utf8').replace(/^\uFEFF/, '').trim();
      if (!text) continue;
      finalContent += `\n\n---\n\n### 附件正文：${att.filename}\n\n${text}`;
      att.inlined = true;
    } catch {
      // Keep reading the main document even if an inline text attachment fails to download.
    }
  }

  let children = [];
  if (doc.hasChild && doc.spaceId && doc.wikiToken) {
    try {
      const nodes = await listItems(request, `/open-apis/wiki/v2/spaces/${identifier(doc.spaceId)}/nodes`, {
        parent_node_token: doc.wikiToken,
      });
      children = nodes.map(item => ({
        title: item.title || item.node_token,
        nodeToken: item.node_token,
        objType: item.obj_type || 'docx',
        hasChild: Boolean(item.has_child),
        url: `${doc.origin || 'https://feishu.cn'}/wiki/${item.node_token}`,
      }));
    } catch {
      children = [];
    }
  }

  const title = deriveDocTitle(resolvedTitle, finalContent, doc.id);
  return {
    kind: doc.kind,
    id: doc.id,
    title,
    sourceKey: [doc.kind, doc.token, doc.wikiToken || ''].join(':'),
    fields: [],
    rows: [],
    content: finalContent.trim(),
    children,
    attachments,
  };
}

export async function readTable(request, table) {
  const { id, title, kind } = table;
  if (kind === 'docx' || kind === 'doc') return readDocument(request, table);
  if (kind === 'bitable') {
    const [definitions, records] = await Promise.all([
      listItems(request, `${table.api}/fields`),
      listItems(request, `${table.api}/records`, table.view ? { view_id: table.view } : {}),
    ]);
    const fields = definitions.map(f => ({ key: f.field_name, label: f.field_name, type: f.is_computed ? 'readonly' : fieldKinds.get(f.type) || 'readonly',
      options: f.property?.options?.map(o => o.name) }));
    return { kind, id, title, sourceKey: [kind, table.token, id, table.view || ''].join(':'), fields,
      rows: records.map(r => ({ id: r.record_id, values: r.fields ?? {} })) };
  }

  const values = [];
  const rowCount = table.grid?.row_count;
  const columnCount = table.grid?.column_count;
  if (rowCount && columnCount) {
    const lastCol = colName(columnCount - 1);
    for (let start = 1; start <= rowCount; start += 1000) {
      const end = Math.min(start + 999, rowCount);
      const block = await sheetValues(request, table, `A${start}:${lastCol}${end}`);
      for (let i = 0; i < block.length; i++) if (block[i]?.some(valuePresent)) values[start - 1 + i] = block[i];
    }
  } else {
    for (const row of await sheetValues(request, table)) values.push(row);
  }
  const headers = values[0] || [];
  const width = values.reduce((max, row) => {
    let length = row?.length ?? 0;
    while (length && !valuePresent(row[length - 1])) length--;
    return Math.max(max, length);
  }, 0);
  // Row 1 is the header. An entirely empty sheet can start with a value in A2.
  const fields = Array.from({ length: Math.max(1, width) }, (_, i) => ({
    key: colName(i), label: String(headers[i] || colName(i)), type: 'cell',
  }));
  const rows = [];
  values.forEach((row, i) => {
    if (i === 0 || !row?.some(valuePresent)) return;
    const data = Object.fromEntries(fields.map((f, col) => [f.key, row[col] ?? '']));
    rows.push({ id: String(i + 1), values: data, stamp: rowStamp(table, i + 1, fields, data) });
  });
  return { kind, id, title, sourceKey: [kind, table.token, id].join(':'), fields, rows };
}

export async function tableOperation(request, url, action = 'list', input = {}) {
  const table = await resolveTable(request, url);
  if (action === 'list') return readTable(request, table);
  if (table.kind === 'docx' || table.kind === 'doc') {
    throw new Error('飞书知识库文档目前仅支持读取和归档，不支持修改表格记录。');
  }
  if (!['create', 'update', 'delete'].includes(action)) throw new Error('未知表格操作。');
  if (input.tableId && table.id !== input.tableId) throw new Error('工作表已变更，请刷新后重试。');
  if (action === 'delete' && input.confirm !== true) throw new Error('请先确认删除这条飞书记录。');
  const fields = input.fields;
  if (action !== 'delete' && (!fields || typeof fields !== 'object' || Array.isArray(fields) || !Object.keys(fields).length)) {
    throw new Error('请至少填写一个字段。');
  }
  if (table.kind === 'bitable') {
    const base = `${table.api}/records`;
    if (action === 'create') return request('POST', base, { body: { fields } });
    const target = `${base}/${identifier(input.id)}`;
    if (action === 'delete') return request('DELETE', target);
    return request('PUT', target, { body: { fields } });
  }

  // Sheets rows have positional IDs. Re-read before writing to detect shifted rows or renamed columns.
  const current = await readTable(request, table);
  const row = current.rows.find(r => r.id === input.id);
  if (action !== 'create' && (!row || !input.stamp || input.stamp !== row.stamp)) {
    throw new Error('行内容或位置已改变，请刷新并重新选择。');
  }
  const number = Number(row?.id);
  if (action === 'delete') {
    return request('DELETE', `${table.api}/dimension_range`, { body: { dimension: {
      sheetId: table.id, majorDimension: 'ROWS', startIndex: number, endIndex: number,
    } } });
  }
  const allowed = new Set(current.fields.map(f => f.key));
  if (Object.keys(fields).some(k => !allowed.has(k))) throw new Error('列已变更，请刷新后重试。');
  if (action === 'create') {
    const next = Number(current.rows.at(-1)?.id ?? 1) + 1;
    const range = `${table.id}!A${next}:${current.fields.at(-1).key}${next}`;
    return request('POST', `${table.api}/values_append`, { params: { insertDataOption: 'INSERT_ROWS' },
      body: { valueRange: { range, values: [current.fields.map(f => fields[f.key] ?? '')] } } });
  }
  const valueRanges = Object.entries(fields).map(([key, value]) => ({
    range: `${table.id}!${key}${number}:${key}${number}`, values: [[value]],
  }));
  return request('POST', `${table.api}/values_batch_update`, { body: { valueRanges } });
}

export async function downloadMedia(request, attachment, maxBytes) {
  const dir = fs.mkdtempSync(path.join(request.cachePath || os.tmpdir(), 'quiteer-feishu-media-'));
  try {
    const api = `/open-apis/drive/v1/medias/${identifier(attachment.fileToken)}/download`;
    await request('GET', api, { output: 'media', cwd: dir, maxBytes, params: attachment.extra ? { extra: attachment.extra } : undefined });
    const file = path.join(dir, 'media');
    if (maxBytes !== undefined && fs.statSync(file).size > maxBytes) throw new Error('附件超过预览大小上限。');
    return fs.readFileSync(file);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

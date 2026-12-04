import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveAccessToken } from './auth.mjs';
import { getLarkCliStatus, larkRequest } from './lark-cli-adapter.mjs';

function identifier(value) {
  if (typeof value !== 'string' || !/^[\w-]+$/.test(value)) throw new Error('飞书链接或记录标识无效。');
  return value;
}

export async function createTableRequest() {
  if ((await getLarkCliStatus()).loggedIn) return larkRequest;
  // Existing explicit OAuth and tenant configurations remain supported.
  const token = await resolveAccessToken();
  return async (method, apiPath, { params, body, output, cwd } = {}) => {
    const url = new URL(apiPath, 'https://open.feishu.cn');
    if (params) url.search = new URLSearchParams(params);
    const response = await fetch(url, { method, signal: AbortSignal.timeout(60_000),
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body) });
    if (!response.ok) throw new Error(`飞书 API 返回错误（HTTP ${response.status}）。`);
    if (output && !response.headers.get('content-type')?.includes('application/json')) {
      fs.writeFileSync(path.join(cwd, output), Buffer.from(await response.arrayBuffer()));
      return;
    }
    const result = await response.json();
    if (result.code !== 0) throw new Error(`飞书 API 返回错误（${result.code}）：${result.msg || '请求失败'}`);
    return result.data;
  };
}

export async function resolveTable(request, rawUrl) {
  const url = new URL(rawUrl);
  const match = /^\/(?:[^/]+\/)?(base|sheets|wiki)\/([\w-]+)\/?$/.exec(url.pathname);
  if (url.protocol !== 'https:' || !/(^|\.)(feishu\.cn|larksuite\.com|larkoffice\.com)$/.test(url.hostname) || !match) {
    throw new Error('请粘贴飞书多维表格、电子表格或知识库表格的分享链接。');
  }
  let [, kind, token] = match;
  if (kind === 'wiki') {
    const { node } = await request('GET', '/open-apis/wiki/v2/spaces/get_node', { params: { token } });
    kind = node?.obj_type;
    token = identifier(node?.obj_token);
  }
  if (kind === 'base' || kind === 'bitable') {
    const base = `/open-apis/bitable/v1/apps/${token}/tables`;
    const tables = url.searchParams.get('table') ? [] : (await request('GET', base)).items;
    const id = identifier(url.searchParams.get('table') || tables?.[0]?.table_id);
    return { kind: 'bitable', token, id, api: `${base}/${id}`, view: url.searchParams.get('view'), title: tables?.[0]?.name || id };
  }
  if (kind !== 'sheets' && kind !== 'sheet') throw new Error('这个知识库页面没有关联飞书表格。');
  const { sheets } = await request('GET', `/open-apis/sheets/v3/spreadsheets/${token}/sheets/query`);
  const id = url.searchParams.get('sheet');
  const sheet = id ? sheets?.find(s => s.sheet_id === id) : sheets?.[0];
  if (!sheet) throw new Error('找不到链接指定的工作表，请检查链接后重试。');
  return { kind: 'sheets', token, id: identifier(sheet.sheet_id), title: sheet.title,
    grid: sheet.grid_properties, api: `/open-apis/sheets/v2/spreadsheets/${token}` };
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

export async function readTable(request, table) {
  const { id, title, kind } = table;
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

export async function downloadMedia(request, attachment) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quiteer-feishu-media-'));
  try {
    const api = `/open-apis/drive/v1/medias/${identifier(attachment.fileToken)}/download`;
    await request('GET', api, { output: 'media', cwd: dir, params: attachment.extra ? { extra: attachment.extra } : undefined });
    return fs.readFileSync(path.join(dir, 'media'));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

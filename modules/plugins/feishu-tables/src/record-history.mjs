import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { beginOperation, traceOperation } from '../../../toolchain/runtime/operation-history.mjs';
import { createTableRequest, readTable, resolveTable, tableOperation } from './feishu-client.mjs';

const labels = { create: '新增飞书记录', update: '修改飞书记录', delete: '删除飞书记录' };
function historyUrl(raw) {
  const url = new URL(raw);
  const result = new URL(url.pathname, url.origin);
  for (const key of ['table', 'sheet']) if (url.searchParams.has(key)) result.searchParams.set(key, url.searchParams.get(key));
  return result.href;
}
function writable(field, value) {
  return field.type !== 'readonly' && !(field.type === 'cell' && value !== null && typeof value === 'object');
}
function recordSnapshot(table, address, recordId, keys, row) {
  const fields = table.fields.filter(f => keys.includes(f.key) && writable(f, row?.values[f.key]));
  return {
    url: address, tableId: table.id, sourceKey: table.sourceKey, kind: table.kind, recordId, undo: null,
    previous: Object.fromEntries(fields.map(f => [f.key, row?.values[f.key] ?? (table.kind === 'sheets' ? '' : null)])),
    skipped: keys.length - fields.length, fields: fields.map(f => [f.key, f.type]),
  };
}
function observeWrite(remote, action, fields, observed) {
  if (observed && remote.fields.every(([key]) => isDeepStrictEqual(observed.values[key] ?? null, fields[key] ?? null))) {
    remote.undo = action === 'create' ? 'delete' : remote.fields.length ? 'update' : null;
    remote.after = observed;
  }
}
export async function writeTrackedRecord(ctx, url, action, input, options = {}) {
  let attemptedWrite = false;
  return traceOperation(ctx, options.label || labels[action], input.id || '', async checkpoint => {
    const request = options.request || await createTableRequest();
    const address = historyUrl(url);
    const table = await tableOperation(request, address);
    if (table.kind === 'docx' || table.kind === 'doc') {
      throw new Error('飞书知识库文档目前仅支持读取和归档，不支持修改或回填记录。');
    }
    const pinnedAddress = new URL(address);
    pinnedAddress.searchParams.set(table.kind === 'sheets' ? 'sheet' : 'table', table.id);
    const row = table.rows.find(item => item.id === input.id);
    if (action !== 'create' && !row) throw new Error('这条飞书记录已不存在。');
    if (input.tableId && input.tableId !== table.id) throw new Error('工作表已变更，请刷新后重试。');
    if (options.expected) checkCurrentRow(options.expected, table.rows.find(item => item.id === options.expected.recordId));
    const keys = action === 'delete' ? Object.keys(row.values) : Object.keys(input.fields || {});
    const remote = recordSnapshot(table, pinnedAddress.href, input.id, keys, row);
    checkpoint(remote);
    const writeRequest = (method, ...args) => {
      if (method !== 'GET') attemptedWrite = true;
      return request(method, ...args);
    };
    const result = await tableOperation(writeRequest, pinnedAddress.href, action, { ...input, tableId: table.id });
    if (action === 'delete') remote.undo = remote.fields.length ? 'create' : null;
    else {
      const apiId = result?.record?.record_id ?? /![A-Z]+(\d+)/.exec(result?.updates?.updatedRange || '')?.[1];
      remote.recordId = input.id || apiId;
      // If the API did not identify the new row, never guess which row a later undo should delete.
      if (remote.recordId) {
        let observed;
        try { observed = (await tableOperation(request, pinnedAddress.href)).rows.find(item => item.id === remote.recordId); }
        catch { /* The remote write succeeded. A failed read-back must not replay it. */ }
        observeWrite(remote, action, input.fields, observed);
      }
    }
    checkpoint(remote);
    return result;
  }, options.parent).catch(error => {
    if (!attemptedWrite) error.beforeWrite = true;
    throw error;
  });
}
export async function writeReportBatch(ctx, url, records, request) {
  request ??= await createTableRequest();
  const address = new URL(historyUrl(url));
  const table = await resolveTable(request, address.href);
  if (table.kind !== 'bitable') throw new Error('批量回填需要飞书多维表格链接。');
  address.searchParams.set('table', table.id);
  const before = await readTable(request, table);
  const rows = new Map(before.rows.map(row => [row.id, row]));
  const pending = new Map();
  const missing = [];
  let submitted = false;
  try {
    for (const { record_id: id, fields } of records) {
      const row = rows.get(id);
      if (!row) throw new Error(`未找到飞书记录 ${id}。`);
      const remote = recordSnapshot(before, address.href, id, Object.keys(fields), row);
      const operation = beginOperation(ctx, '回填飞书记录', id);
      pending.set(id, { operation, remote });
      operation.checkpoint(remote);
    }
    submitted = true;
    const result = await request('POST', `${table.api}/records/batch_update`, { body: { records } });
    const receipts = new Map((result?.records ?? []).map(record => [record.record_id, record]));
    for (const { record_id: id, fields } of records) {
      const receipt = receipts.get(id);
      if (!receipt) { missing.push(id); continue; }
      const { operation, remote } = pending.get(id);
      observeWrite(remote, 'update', fields, { id, values: receipt.fields ?? {} });
      operation.checkpoint(remote);
      operation.finish('success');
      pending.delete(id);
    }
    if (missing.length) throw new Error('飞书回执缺少记录 ' + missing.join(', '));
    return records.map(record => record.record_id);
  } catch (error) {
    for (const { operation } of pending.values()) operation.finish('failed');
    if (submitted) throw new Error(`${error.message}。请先核对原表再重试。`, { cause: error });
    throw error;
  }
}
function checkCurrentRow(remote, row) {
  if (remote.undo !== 'create') {
    if (!row || (remote.after?.stamp && row.stamp !== remote.after.stamp)) throw new Error('记录或行位置已变化，请核对原表。');
    const keys = remote.undo === 'delete' ? [...new Set([...Object.keys(row.values), ...Object.keys(remote.after.values)])] : Object.keys(remote.previous);
    if (keys.some(k => !isDeepStrictEqual(row.values[k], remote.after.values[k]))) throw new Error('飞书记录已有后续修改，请核对原表。');
  } else if (remote.kind === 'bitable' && row) throw new Error('原飞书记录已存在，请核对原表。');
}
export async function previewRecord(entry, request) {
  const remote = entry.remote;
  if (!remote?.undo || entry.restoring || entry.restoredAt) throw new Error('这条飞书操作已恢复或无法自动恢复。');
  const table = await tableOperation(request, remote.url);
  if (table.sourceKey !== remote.sourceKey || remote.fields.some(([key, type]) => !table.fields.some(f => f.key === key && f.type === type))) {
    throw new Error('飞书表格或字段已变化，请核对原表。');
  }
  const row = table.rows.find(r => r.id === remote.recordId);
  checkCurrentRow(remote, row);
  const token = createHash('sha256').update(JSON.stringify([entry.id, table.sourceKey, remote.undo, row ?? null, remote.fields])).digest('hex');
  const effect = remote.undo === 'create' ? '将可写字段恢复为一条新记录。电子表格会追加到末尾。'
    : remote.undo === 'delete' ? '将从飞书原表删除当时新增的记录。' : '将把修改过的可写字段恢复到操作前。';
  return { token, conflicts: 0, kind: 'feishu', targets: [remote.recordId || table.title], description: effect +
    (remote.skipped ? ` 有 ${remote.skipped} 个只读或不支持写入的字段。` : '') };
}

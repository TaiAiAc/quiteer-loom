// Edit only Loom's entries. Keep user-owned keys, hooks, comments and TOML tables.
import { isDeepStrictEqual as same } from 'node:util';
import type { ParseError } from 'jsonc-parser';
import { toolchainRequire } from './dependencies.js';

const { applyEdits, modify, parse }: typeof import('jsonc-parser') = toolchainRequire('jsonc-parser');
const { parse: parseToml }: typeof import('smol-toml') = toolchainRequire('smol-toml');
const { isSeq, parseDocument }: typeof import('yaml') = toolchainRequire('yaml');

export type Format = 'json' | 'hooks' | 'toml' | 'dsh';
export type Fields = Record<string, unknown>;
export interface Edit { text: string; claims: Fields; conflicts: string[] }

function object(v: unknown): v is Fields { return !!v && typeof v === 'object' && !Array.isArray(v); }
function json(text: string): Fields {
  const errors: ParseError[] = [];
  const value = parse(text || '{}', errors, { allowTrailingComma: true });
  if (errors.length || !object(value)) throw new Error('JSON 配置无法解析。');
  return value;
}
function set(text: string, path: (string | number)[], value: unknown): string {
  return applyEdits(text || '{}', modify(text || '{}', path, value, {
    formattingOptions: { insertSpaces: true, tabSize: 2, eol: text.includes('\r\n') ? '\r\n' : '\n' },
  }));
}
export function editConfig(format: Format, input: string, owned: Fields, desired: Fields, name = 'shadow-toolchain'): Edit {
  const suffix = name === 'shadow-toolchain' ? '' : ' [' + name + ']';
  const start = '# >>> Quiteer Loom managed MCP' + suffix;
  const end = '# <<< Quiteer Loom managed MCP' + suffix;
  let text = input;
  const claims = { ...owned };
  const conflicts: string[] = [];
  if (format === 'json') {
    const servers = json(text).mcpServers ?? {};
    if (!object(servers)) throw new Error('mcpServers 格式无效。');
    const current = servers[name];
    if (current !== undefined && (!owned.mcp || !same(current, owned.mcp))) conflicts.push(name);
    else if (!same(current, desired.mcp)) text = set(text, ['mcpServers', name], desired.mcp);
    if (!conflicts.length) { if (desired.mcp) claims.mcp = desired.mcp; else delete claims.mcp; }
  } else if (format === 'hooks') {
    for (const event of new Set([...Object.keys(owned), ...Object.keys(desired)])) {
      const hooks = json(text).hooks ?? {};
      if (!object(hooks)) throw new Error('hooks 格式无效。');
      const list = hooks[event] ?? [];
      if (!Array.isArray(list)) throw new Error(event + ' 格式无效。');
      const index = owned[event] ? list.findIndex(row => same(row, owned[event])) : -1;
      if (index < 0 && list.some(row => Array.isArray(row?.hooks) && row.hooks.some((h: Fields) =>
        typeof h?.command === 'string' && /\bshadow-check(?:\.exe)?\b/i.test(h.command)))) {
        conflicts.push(event); continue;
      }
      const want = desired[event];
      if (index >= 0 && !same(list[index], want)) text = set(text, ['hooks', event, index], want);
      if (index < 0 && want) text = set(text, ['hooks', event, -1], want);
      if (want) claims[event] = want; else delete claims[event];
    }
  } else if (format === 'toml') {
    const servers = parseToml(text).mcp_servers;
    const block = owned.block;
    const current = object(servers) ? servers[name] : undefined;
    if (typeof block === 'string' && text.includes(block) && same(current && JSON.parse(JSON.stringify(current)), owned.mcp)) {
      if (same(desired.mcp, owned.mcp)) return { text, claims, conflicts };
      text = text.replace(block, '');
      delete claims.block; delete claims.mcp;
    } else if (current !== undefined || text.split(/\r?\n/).some(line => line === start || line === end)) {
      return { text, claims, conflicts: [name] };
    } else { delete claims.mcp; delete claims.block; }
    if (desired.mcp) {
      const mcp = desired.mcp as { command: string; args: string[] };
      const block = [start, '[mcp_servers.' + name + ']', 'command = ' + JSON.stringify(mcp.command),
        'args = ' + JSON.stringify(mcp.args), end, ''].join('\n');
      text += (text && !text.endsWith('\n') ? '\n' : '') + block;
      parseToml(text);
      claims.block = block; claims.mcp = mcp;
    }
  } else {
    let doc = parseDocument(text);
    if (!doc.errors.length && !doc.contents) doc = parseDocument(text + '\n[]\n');
    if (doc.errors.length || (doc.contents && !isSeq(doc.contents))) throw new Error('Cordis patch 必须是有效的 YAML 列表。');
    const entries: unknown[] = doc.toJS() ?? [];
    const index = owned.mcp ? entries.findIndex(row => same(row, owned.mcp)) : -1;
    const providerId = name === 'shadow-toolchain' ? 'quiteer-loom' : name;
    const serverName = name === 'shadow-toolchain' ? 'loom' : name;
    const collision = entries.some((row, n) => n !== index && object(row) && Array.isArray(row.insert)
      && row.insert.some((p: Fields) => p?.id === providerId || (object(p?.config) && p.config.serverName === serverName)));
    if (collision) return { text, claims, conflicts: [serverName] };
    if (index >= 0 && same(owned.mcp, desired.mcp)) return { text, claims, conflicts };
    if (index >= 0) doc.delete(index);
    if (desired.mcp) {
      doc.add(desired.mcp); claims.mcp = desired.mcp;
    } else delete claims.mcp;
    if (index >= 0 || desired.mcp) text = String(doc);
  }
  return { text, claims, conflicts };
}

/** Reconcile all entries in memory before the host file is replaced once. */
export function editHostConfig(format: Format, original: string, owned: Fields, desired: Fields, pluginsOnly = false): Edit {
  if (pluginsOnly && format === 'hooks') return { text: original, claims: {}, conflicts: [] };
  if (format === 'hooks') return editConfig(format, original, owned, desired);
  const { plugins: before = {}, ...coreOwned } = owned;
  const { plugins: after = {}, ...coreDesired } = desired;
  if (!object(before) || !object(after)) throw new Error('Invalid plugin claims.');
  const edit: Edit = pluginsOnly ? { text: original, claims: {}, conflicts: [] } : editConfig(format, original, coreOwned, coreDesired);
  const claims: Fields = Object.create(null);
  for (const id of [...new Set([...Object.keys(before), ...Object.keys(after)])].sort()) {
    const previous = before[id];
    const next = after[id];
    const result = editConfig(format, edit.text, object(previous) ? previous : {}, object(next) ? next : {}, 'loom-' + id);
    edit.text = result.text;
    edit.conflicts.push(...result.conflicts);
    if (Object.keys(result.claims).length) claims[id] = result.claims;
  }
  if (Object.keys(claims).length) edit.claims.plugins = claims;
  return edit;
}

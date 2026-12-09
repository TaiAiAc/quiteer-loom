import fs from 'node:fs';
import path from 'node:path';

const databaseTypes = new Set(['postgres', 'mysql', 'sqlite', 'sqlserver']);
export const defaultTimeoutMs = 10_000;

export function validDbType(value) {
  return databaseTypes.has(value);
}

export function validTimeout(value) {
  return Number.isInteger(value) && value >= 1 && value <= 120_000;
}

// Do not retain URL parser exceptions; Node includes the input in some of them.
export function parseDsn(dsn) {
  if (typeof dsn !== 'string' || !dsn || dsn.length > 16_384 || /[\u0000-\u001f\u007f]/u.test(dsn)) return;
  if (dsn.startsWith('sqlite:///')) {
    const file = dsn.slice('sqlite:///'.length).replace(/%(25|3F)/gi, value => value === '%25' ? '%' : '?');
    if (!file || /[?#]/u.test(dsn)) return;
    if (file === ':memory:') return { type: 'sqlite', file };
    if (path.isAbsolute(file)) return { type: 'sqlite', file };
    // The leading slash is part of the POSIX path; DBHub treats ./ as config-relative.
    if (process.platform !== 'win32' && !file.startsWith('.')) return { type: 'sqlite', file: '/' + file };
    return;
  }

  if (/\s/u.test(dsn) || !/^(?:postgres(?:ql)?|mysql|sqlserver):\/\//u.test(dsn)) return;
  try {
    const url = new URL(dsn);
    const type = url.protocol === 'postgresql:' ? 'postgres' : url.protocol.slice(0, -1);
    if (!url.hostname || url.pathname.length <= 1 || url.hash) return;
    const secrets = [url.username, url.password].flatMap(value => [value, decodeURIComponent(value)]);
    for (const [key, value] of url.searchParams) {
      if (/pass|pwd|secret|token|credential|key/i.test(key)) secrets.push(value, encodeURIComponent(value));
    }
    return { type, secrets };
  } catch {
    return undefined;
  }
}

export function dsnStatus(config) {
  if (!config.dsn || !config.dbType) return 'missing';
  const parsed = parseDsn(config.dsn);
  if (!parsed || parsed.type !== config.dbType) return 'invalid';
  if (parsed.type === 'sqlite' && parsed.file !== ':memory:') {
    try {
      if (!fs.statSync(parsed.file, { throwIfNoEntry: false })?.isFile()) return 'sqlite-missing';
    } catch {
      return 'sqlite-missing';
    }
  }
  return 'valid';
}

export function redactSchema(data, dsn) {
  const parsed = parseDsn(dsn);
  const secrets = [...new Set([dsn, ...(parsed?.secrets ?? []), parsed?.file])]
    .filter(Boolean).sort((a, b) => b.length - a.length);
  const mask = text => secrets.reduce((result, secret) => result.replaceAll(secret, '********'), text);
  return {
    results: data.results.map(item => Object.fromEntries(
      ['name', 'schema', 'table', 'type'].filter(key => typeof item?.[key] === 'string')
        .map(key => [key, mask(item[key])]),
    )),
    truncated: data.truncated === true,
  };
}

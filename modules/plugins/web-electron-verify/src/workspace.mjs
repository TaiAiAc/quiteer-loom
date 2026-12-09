import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const id = 'web-electron-verify';
export const manifest = JSON.parse(fs.readFileSync(new URL('../plugin.json', import.meta.url), 'utf8'));

export class VerifyError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.code = code;
    this.details = details;
  }
}

export const digest = value => createHash('sha256').update(value).digest('hex');

export function workspace(root, env = process.env, home = os.homedir()) {
  const projectRoot = fs.realpathSync(path.resolve(root));
  if (!fs.statSync(projectRoot).isDirectory()) throw new VerifyError('INVALID_PROJECT', 'Expected a project directory.');
  // The standalone command uses the same canonical root and hash as ShadowWorkspace.
  const projectHash = digest(projectRoot).slice(0, 16);
  const base = path.resolve(env.SHADOW_TOOLCHAIN_CACHE_DIR ||
    path.join(env.XDG_CACHE_HOME || path.join(home, '.cache'), 'shadow-toolchain'));
  const cachePath = path.join(base, projectHash, 'plugins', id);
  const configPath = path.join(home, '.config', 'quiteer-loom', 'plugin-settings', projectHash, id + '.json');
  plainDirectory(cachePath, projectRoot);
  return { projectRoot, projectHash, cachePath, configPath };
}

export function plainDirectory(dir, projectRoot, create = false) {
  const relative = path.relative(projectRoot, dir);
  if (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep)) {
    throw new VerifyError('CACHE_UNSAFE', 'Verification cache must be outside the project.');
  }
  const parent = path.dirname(dir);
  if (parent !== dir) plainDirectory(parent, projectRoot, create);
  let info = fs.lstatSync(dir, { throwIfNoEntry: false });
  if (!info && create) {
    try { fs.mkdirSync(dir, { mode: 0o700 }); } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
    info = fs.lstatSync(dir, { throwIfNoEntry: false });
  }
  if (info && (!info.isDirectory() || info.isSymbolicLink())) {
    throw new VerifyError('CACHE_UNSAFE', 'Verification cache must use plain directories.');
  }
}

export function readConfig(configPath, overrides = {}) {
  let values = {};
  try {
    values = JSON.parse(fs.readFileSync(configPath, 'utf8')).values;
    if (!values || typeof values !== 'object' || Array.isArray(values)) throw new Error();
  } catch (error) {
    if (error.code !== 'ENOENT') throw new VerifyError('CONFIG_INVALID', 'Could not read plugin settings.');
  }
  return normalizeConfig({ ...values, ...overrides });
}

export function normalizeConfig(values = {}) {
  const config = {};
  for (const { key, type, default: fallback } of manifest.configSchema) {
    const value = Object.hasOwn(values, key) ? values[key] : fallback;
    if (value === undefined) continue;
    if (typeof value !== type) throw new VerifyError('CONFIG_INVALID', 'Invalid value for ' + key + '.');
    config[key] = value;
  }
  let endpoint;
  try { endpoint = new URL(config.cdpEndpoint); } catch { /* Report a structured config error below. */ }
  if (!endpoint || !['http:', 'https:'].includes(endpoint.protocol) ||
      endpoint.username || endpoint.password || endpoint.search || endpoint.hash) {
    throw new VerifyError('CONFIG_INVALID', 'cdpEndpoint must be an HTTP(S) URL without credentials, query or fragment.');
  }
  config.cdpEndpoint = endpoint.href.replace(/\/$/, '');
  return config;
}

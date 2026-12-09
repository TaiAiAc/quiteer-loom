import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export class GraphifyError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.code = code;
    this.details = details;
  }
}

function unsafe() {
  throw new GraphifyError('PLUGIN_STORAGE_UNSAFE', 'Graphify cache must be outside the project and contain only regular files and directories.');
}

function contains(parent, target) {
  const relative = path.relative(parent, target);
  return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep);
}

export function projectCache(projectRoot) {
  const hash = createHash('sha256').update(projectRoot).digest('hex').slice(0, 16);
  const base = path.join(fs.realpathSync(os.homedir()), '.cache', 'shadow-toolchain');
  return path.join(base, hash, 'plugins', 'graphify');
}

export function checkCache(projectRoot, cache, create = false) {
  if (contains(projectRoot, cache) || contains(cache, projectRoot)) unsafe();
  const root = path.parse(cache).root;
  let parent = root;
  for (const part of path.relative(root, cache).split(path.sep)) {
    const next = path.join(parent, part);
    let stat = fs.lstatSync(next, { throwIfNoEntry: false });
    if (!stat && create) {
      try { fs.mkdirSync(next, { mode: 0o700 }); } catch (error) {
        if (error.code !== 'EEXIST') throw error;
      }
      stat = fs.lstatSync(next);
    }
    if (!stat) return false;
    if (!stat.isDirectory() || stat.isSymbolicLink() || path.relative(next, fs.realpathSync(next))) unsafe();
    parent = next;
  }
  return true;
}

export function cacheBytes(dir) {
  let bytes = 0;
  for (const name of fs.readdirSync(dir)) {
    const file = path.join(dir, name);
    const stat = fs.lstatSync(file);
    if (stat.isDirectory() && !stat.isSymbolicLink() && !path.relative(file, fs.realpathSync(file))) {
      bytes += cacheBytes(file);
    } else if (stat.isFile() && stat.nlink === 1) {
      bytes += stat.size;
    } else {
      unsafe();
    }
  }
  return bytes;
}

export async function withCache(projectRoot, cache, run) {
  checkCache(projectRoot, cache, true);
  const lock = path.join(cache, '.lock');
  try { fs.mkdirSync(lock); } catch (error) {
    if (error.code === 'EEXIST') throw new GraphifyError('PLUGIN_BUSY', 'Graphify cache is locked by another invocation.');
    throw error;
  }
  try {
    cacheBytes(cache);
    const current = path.join(cache, 'current');
    const previous = path.join(cache, '.previous');
    if (fs.existsSync(previous)) {
      if (fs.existsSync(current)) fs.rmSync(previous, { recursive: true });
      else fs.renameSync(previous, current);
    }
    for (const name of fs.readdirSync(cache)) {
      if (name.startsWith('.stage-')) fs.rmSync(path.join(cache, name), { recursive: true });
    }
    return await run(current, previous);
  } finally {
    fs.rmdirSync(lock);
  }
}
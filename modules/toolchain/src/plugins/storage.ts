import fs from 'node:fs';
import path from 'node:path';
import { setImmediate as yieldIO } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { isPluginId, PluginError } from '@shadow/protocol';
import type { PluginSettings, PluginStorage } from '@shadow/protocol';

function stat(file: string): fs.Stats | undefined {
  return fs.lstatSync(file, { throwIfNoEntry: false });
}

function contains(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

function unsafe(): never {
  throw new PluginError('PLUGIN_STORAGE_UNSAFE', 'Plugin storage must be a plain path outside the host project.');
}

function storageOperation<T>(run: () => T): T {
  try {
    return run();
  } catch (error) {
    if (error instanceof PluginError) throw error;
    throw new PluginError('PLUGIN_STORAGE_ERROR', 'Plugin storage operation failed.');
  }
}

export class LocalPluginStorage implements PluginStorage {
  constructor(
    private readonly projectRoot: string,
    private readonly cacheRoot: string,
    private readonly settingsRoot: string,
    private readonly privateSettings: ReadonlyMap<string, string> = new Map(),
  ) {}

  private directory(dir: string, create = false): string {
    const resolved = path.resolve(dir);
    if (contains(this.projectRoot, resolved)) unsafe();
    const parent = path.dirname(resolved);
    if (parent !== resolved) this.directory(parent, create);
    const info = stat(resolved);
    if (info && (!info.isDirectory() || info.isSymbolicLink())) unsafe();
    if (!info && create) {
      try {
        fs.mkdirSync(resolved, { mode: 0o700 });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
      const created = stat(resolved);
      if (!created?.isDirectory() || created.isSymbolicLink()) unsafe();
    }
    return resolved;
  }

  private settingsFile(id: string, create = false): string {
    if (!isPluginId(id)) unsafe();
    const file = path.join(this.directory(this.privateSettings.get(id) ?? this.settingsRoot, create), id + '.json');
    const info = stat(file);
    if (info && (!info.isFile() || info.nlink !== 1)) unsafe();
    return file;
  }

  read(id: string, enabledByDefault: boolean): PluginSettings {
    return storageOperation(() => {
      const file = this.settingsFile(id);
      const data: PluginSettings = stat(file)
        ? JSON.parse(fs.readFileSync(file, 'utf8'))
        : { enabled: enabledByDefault, values: {} };
      const counter = this.nativeCounter(id, file);
      if (counter && stat(counter)) {
        const raw = fs.readFileSync(counter, 'utf8').trim();
        if (!/^\d+$/.test(raw)) throw new Error('Malformed failure count.');
        const count = Number(raw);
        if (count !== data.failures) data.statusFailure = false;
        data.failures = count;
      }
      if (typeof data?.enabled !== 'boolean' || (data.failures !== undefined && (!Number.isSafeInteger(data.failures) || data.failures < 0)) || !data.values || typeof data.values !== 'object' || Array.isArray(data.values)) {
        throw new Error('Malformed settings.');
      }
      return data;
    });
  }

  // Native calls can run offline. Only the failure count is shared with Rust.
  private nativeCounter(id: string, settings: string): string | undefined {
    if (id !== 'port-radar' && id !== 'git-safety') return;
    const file = path.join(path.dirname(settings), id + '.failures');
    const info = stat(file);
    if (info && (!info.isFile() || info.nlink !== 1)) unsafe();
    return file;
  }

  private replace(file: string, value: string): void {
    const temp = file + '.' + randomUUID() + '.tmp';
    try {
      fs.writeFileSync(temp, value + '\n', { flag: 'wx', mode: 0o600 });
      fs.renameSync(temp, file);
    } finally {
      fs.rmSync(temp, { force: true });
    }
  }

  write(id: string, settings: PluginSettings): void {
    storageOperation(() => {
      const file = this.settingsFile(id, true);
      this.replace(file, JSON.stringify(settings));
    });
  }

  writeFailures(id: string, settings: PluginSettings): void {
    storageOperation(() => {
      const file = this.settingsFile(id, true);
      const counter = this.nativeCounter(id, file);
      this.replace(file, JSON.stringify(settings));
      if (counter) this.replace(counter, String(settings.failures ?? 0));
    });
  }

  cachePath(id: string): string {
    if (!isPluginId(id)) unsafe();
    return path.join(this.cacheRoot, id);
  }

  resolveCachePath(id: string, relative: string): string {
    if (!relative || relative.includes('\0') || path.win32.isAbsolute(relative) || relative.includes(':') ||
      relative.split(/[\\/]/).some(part => !part || part === '..' || part === '.')) unsafe();
    const root = this.ensureCache(id);
    return path.join(root, ...relative.split(/[\\/]/));
  }

  ensureCache(id: string): string {
    return storageOperation(() => {
      this.cacheEntries(id);
      return this.directory(this.cachePath(id), true);
    });
  }

  private *scan(id: string): Generator<void, number> {
    const pending = [this.directory(this.cachePath(id))];
    const deadline = performance.now() + 15_000;
    const links = new Map<string, { found: number; expected: number }>();
    let bytes = 0;
    let visited = 0;
    for (let file = pending.pop(); file !== undefined; file = pending.pop()) {
      if (++visited % 64 === 0) yield;
      if (performance.now() > deadline) throw new PluginError('PLUGIN_TIMEOUT', 'Plugin cache scan timed out.');
      const info = stat(file);
      if (!info) continue;
      if (info.isSymbolicLink()) unsafe();
      if (info.isDirectory()) {
        for (const entry of fs.readdirSync(file)) pending.push(path.join(file, entry));
      } else if (info.isFile()) {
        if (info.nlink > 1) {
          const key = info.dev + ':' + info.ino;
          const link = links.get(key) ?? { found: 0, expected: info.nlink };
          link.found++;
          links.set(key, link);
        }
        bytes += info.size;
      } else {
        unsafe();
      }
    }
    for (const link of links.values()) if (link.found !== link.expected) unsafe();
    return bytes;
  }

  private cacheEntries(id: string): number {
    const scan = this.scan(id);
    let step = scan.next();
    while (!step.done) step = scan.next();
    return step.value;
  }

  async measureCacheAsync(id: string): Promise<number> {
    const scan = this.scan(id);
    let step = storageOperation(() => scan.next());
    while (!step.done) {
      await yieldIO();
      step = storageOperation(() => scan.next());
    }
    return step.value;
  }

  async ensureCacheAsync(id: string): Promise<string> {
    await this.measureCacheAsync(id);
    return storageOperation(() => this.directory(this.cachePath(id), true));
  }

  measureCache(id: string): number {
    return storageOperation(() => this.cacheEntries(id));
  }

  clearCache(id: string): void {
    storageOperation(() => {
      this.cacheEntries(id);
      const root = this.cachePath(id);
      // Active leases protect other editors. Clearing generated files must preserve them.
      if (id === 'git-safety' && stat(path.join(root, 'locks.json'))) {
        for (const name of fs.readdirSync(root)) {
          if (name !== 'locks.json') fs.rmSync(path.join(root, name), { recursive: true, force: true });
        }
        return;
      }
      fs.rmSync(root, { recursive: true, force: true });
    });
  }
}

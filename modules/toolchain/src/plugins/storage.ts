import fs from 'node:fs';
import path from 'node:path';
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
    private readonly cacheNames: ReadonlyMap<string, string> = new Map(),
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
      let raw: string;
      try {
        raw = fs.readFileSync(file, 'utf8');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { enabled: enabledByDefault, values: {} };
        throw error;
      }
      const data = JSON.parse(raw) as PluginSettings;
      if (typeof data?.enabled !== 'boolean' || !data.values || typeof data.values !== 'object' || Array.isArray(data.values)) {
        throw new Error('Malformed settings.');
      }
      return data;
    });
  }

  write(id: string, settings: PluginSettings): void {
    storageOperation(() => {
      const file = this.settingsFile(id, true);
      const temp = file + '.' + randomUUID() + '.tmp';
      try {
        fs.writeFileSync(temp, JSON.stringify(settings) + '\n', { flag: 'wx', mode: 0o600 });
        fs.renameSync(temp, file);
      } finally {
        fs.rmSync(temp, { force: true });
      }
    });
  }

  cachePath(id: string): string {
    const name = this.cacheNames.get(id) ?? id;
    if (!isPluginId(id) || !isPluginId(name)) unsafe();
    return path.join(this.cacheRoot, name);
  }

  ensureCache(id: string): string {
    return storageOperation(() => {
      this.cacheEntries(id);
      return this.directory(this.cachePath(id), true);
    });
  }

  private cacheEntries(id: string): number {
    const pending = [this.directory(this.cachePath(id))];
    let bytes = 0;
    for (let file = pending.pop(); file !== undefined; file = pending.pop()) {
      const info = stat(file);
      if (!info) continue;
      if (info.isSymbolicLink()) unsafe();
      if (info.isDirectory()) {
        for (const entry of fs.readdirSync(file)) pending.push(path.join(file, entry));
      } else if (info.isFile()) {
        bytes += info.size;
      } else {
        unsafe();
      }
    }
    return bytes;
  }

  measureCache(id: string): number {
    return storageOperation(() => this.cacheEntries(id));
  }

  clearCache(id: string): void {
    storageOperation(() => {
      this.cacheEntries(id);
      fs.rmSync(this.cachePath(id), { recursive: true, force: true });
    });
  }
}

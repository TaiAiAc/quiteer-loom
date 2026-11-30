import fs from 'node:fs';
import path from 'node:path';
import { readinessProbe } from './probe.mjs';

async function resolveConfig(value, env) {
  return (typeof value === 'function' ? await value(env) : await value) ?? {};
}

function resolveInput(input, base) {
  if (typeof input === 'string') return path.resolve(base, input);
  if (Array.isArray(input)) return input.map(value => resolveInput(value, base));
  return Object.fromEntries(Object.entries(input).map(([key, value]) => [key, resolveInput(value, base)]));
}

function defaultEntry(root, part) {
  for (const name of ['index', part]) {
    for (const ext of ['ts', 'js', 'mts', 'mjs', 'cts', 'cjs']) {
      const file = path.join(root, 'src', part, name + '.' + ext);
      if (fs.existsSync(file)) return file;
    }
  }
  throw new Error('Missing ' + part + ' entry for ' + root);
}

export function composeConfig(host, { root, run, electron, dev, port, probe }) {
  const server = { host: '127.0.0.1', port, strictPort: true, open: false, https: false };
  return async env => {
    const cfg = await resolveConfig(host, env);
    const cache = path.join(run, 'vite-cache');
    const out = path.join(run, 'build-out');
    const probes = dev ? [readinessProbe(probe)] : [];
    if (!electron) {
      return { ...cfg, plugins: [...probes, ...(cfg.plugins ?? [])], root: path.resolve(root, cfg.root ?? '.'),
        cacheDir: cache, build: { ...cfg.build, outDir: out }, server: { ...cfg.server, ...server } };
    }

    const result = { ...cfg };
    for (const part of ['main', 'preload', 'renderer']) {
      if (!cfg[part]) continue;
      const c = await resolveConfig(cfg[part], env);
      const renderer = part === 'renderer';
      const base = path.resolve(root, c.root ?? (renderer ? 'src/renderer' : '.'));
      const rollup = { ...c.build?.rollupOptions };
      const lib = c.build?.lib;
      if (rollup.input) rollup.input = resolveInput(rollup.input, root);
      else if (renderer) rollup.input = path.join(base, 'index.html');
      else if (!lib?.entry) rollup.input = defaultEntry(root, part);

      const output = path.join(out, part);
      const plugins = [...(renderer ? probes : []), ...(c.plugins ?? [])];
      if (part === 'main' && dev) {
        plugins.push({
          name: 'loom-electron-entry',
          writeBundle(_, bundle) {
            const entries = Object.values(bundle).filter(x => x.type === 'chunk' && x.isEntry);
            if (entries.length !== 1) throw new Error('Shadow Dev requires one Electron main entry.');
            process.env.LOOM_MAIN_ENTRY = path.join(output, entries[0].fileName);
            process.env.ELECTRON_ENTRY = path.join(run, 'electron-entry.cjs');
          },
        });
      }
      result[part] = { ...c, root: base, envDir: path.resolve(root, c.envDir ?? '.'), plugins,
        cacheDir: path.join(cache, part), build: { ...c.build, outDir: output, rollupOptions: rollup,
          ...(lib?.entry ? { lib: { ...lib, entry: resolveInput(lib.entry, root) } } : {}) },
        ...(renderer ? { server: { ...c.server, ...server } } : {}) };
    }
    return result;
  };
}

import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';

const extensions = ['js', 'mjs', 'ts', 'cjs', 'mts', 'cts'];

function findConfig(root: string, name: string): string | undefined {
  return extensions.map(ext => path.join(root, name + '.' + ext)).find(file => fs.existsSync(file));
}

/** Resolve the project's installed tool, including dependencies hoisted by a workspace. */
function packageBin(root: string, name: string): string {
  const require = createRequire(path.join(root, 'package.json'));
  for (const dir of require.resolve.paths(name) ?? []) {
    const pkg = path.join(dir, name, 'package.json');
    if (!fs.existsSync(pkg)) continue;
    const { bin } = JSON.parse(fs.readFileSync(pkg, 'utf8'));
    return fs.realpathSync(path.join(dir, name, typeof bin === 'string' ? bin : bin[name]));
  }
  throw new Error('Project dependency is missing: ' + name);
}

export function prepareShadowCommand(root: string, run: string, dev: boolean, port: number, mode?: string) {
  const electronConfig = findConfig(root, 'electron.vite.config');
  const host = electronConfig ?? findConfig(root, 'vite.config');
  const name = electronConfig ? 'electron-vite' : 'vite';
  const cli = packageBin(root, name);
  const config = path.join(run, 'shadow.' + name + '.config.mjs');
  // Loading this wrapper from the shadow directory keeps electron-vite's temporary bundle there.
  const deps = createRequire(path.join(root, 'package.json')).resolve.paths(name)!
    .find(dir => fs.existsSync(path.join(dir, name, 'package.json')))!;
  if (process.platform !== 'win32') fs.symlinkSync(deps, path.join(run, 'node_modules'), 'dir');
  const probe = '/__loom_ready_' + randomUUID();
  const windowMarker = electronConfig && dev ? path.join(run, 'window-ready') : undefined;
  const bootstrap = path.join(run, 'electron-entry.cjs');
  if (windowMarker) {
    fs.writeFileSync(bootstrap, [
      "const { app } = require('electron');",
      "const fs = require('node:fs');",
      "const { pathToFileURL } = require('node:url');",
      'app.setAppPath(' + JSON.stringify(root) + ');',
      "app.on('web-contents-created', (_, contents) => contents.once('did-finish-load', () => {",
      "  if (contents.getURL().startsWith(process.env.ELECTRON_RENDERER_URL + '/'))",
      "    fs.writeFileSync(" + JSON.stringify(windowMarker) + ", 'ready');",
      "}));",
      "import(pathToFileURL(process.env.LOOM_MAIN_ENTRY).href).catch(err => { console.error(err); app.exit(1); });",
    ].join('\n'));
  }
  const compose = fileURLToPath(new URL('../../runtime/compose-config.mjs', import.meta.url));
  const specifier = (file: string) => {
    const relative = path.relative(run, file).split(path.sep).join('/');
    return JSON.stringify(path.isAbsolute(relative) ? relative : './' + relative);
  };
  const wrapper = [
    host ? 'import host from ' + specifier(host) + ';' : 'const host = {};',
    'import { composeConfig } from ' + specifier(compose) + ';',
    'export default composeConfig(host, ' + JSON.stringify({ root, run, electron: !!electronConfig, dev, port, probe }) + ');',
  ];
  fs.writeFileSync(config, wrapper.join('\n'), { flag: 'wx' });
  const args = [...(dev ? [] : ['build']), ...(electronConfig ? [run] : []), '--config', config];
  if (!electronConfig) args.push('--configLoader', 'runner');
  if (mode) args.push('--mode', mode);
  return { cli, args, dependencies: deps, probe, windowMarker };
}

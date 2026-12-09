import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { normalizeConfig, VerifyError } from './workspace.mjs';

const exec = promisify(execFile);
const tools = [
  ['playwright-cli', '@playwright/cli', 'Playwright CLI'],
  ['chrome-devtools-mcp', 'chrome-devtools-mcp', 'Chrome DevTools MCP'],
];

export function locate(name, pkg, env = process.env) {
  const searchPath = env.PATH ?? env.Path ?? '';
  for (const entry of searchPath.split(path.delimiter)) {
    const folder = entry.replace(/^"|"$/g, '');
    if (!path.isAbsolute(folder)) continue;
    if (process.platform !== 'win32' && fs.existsSync(path.join(folder, name))) {
      return { file: path.join(folder, name), prefix: [] };
    }
    if (fs.existsSync(path.join(folder, name + '.exe'))) return { file: path.join(folder, name + '.exe'), prefix: [] };
    // Resolve npm's Windows shims to their JS bin without executing a command shell.
    if (!fs.existsSync(path.join(folder, name + '.cmd'))) continue;
    const packages = path.basename(folder) === '.bin' ? path.dirname(folder) : path.join(folder, 'node_modules');
    const root = path.join(packages, pkg);
    try {
      const bin = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).bin;
      const script = path.join(root, typeof bin === 'string' ? bin : bin[name]);
      if (fs.statSync(script).isFile()) return { file: process.execPath, prefix: [script] };
    } catch { /* Look for the next PATH entry. */ }
  }
}

export async function invoke(tool, args, cwd, env = process.env, timeout = 25_000) {
  return (await exec(tool.file, [...tool.prefix, ...args], {
    cwd, env, timeout, windowsHide: true, maxBuffer: 16 * 1024 * 1024,
  })).stdout.trim();
}

export async function probeCdp(endpoint, signal) {
  try {
    const response = await fetch(endpoint + '/json/version', {
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(2500)]) : AbortSignal.timeout(2500),
      redirect: 'error',
    });
    if (!response.ok) return;
    const version = await response.json();
    if (typeof version.Browser === 'string' && /^wss?:\/\//.test(version.webSocketDebuggerUrl)) return version.Browser;
  } catch { /* Connection and protocol failures share the same diagnostic. */ }
}

export async function inspect(config, options = {}) {
  const { env = process.env, cwd, signal } = options;
  const available = {};
  const checks = await Promise.all([...tools.map(async ([name, pkg, label]) => {
    const tool = locate(name, pkg, env);
    try {
      if (tool) {
        const version = await invoke(tool, ['--version'], cwd, env, 15_000);
        if (version) {
          available[name] = tool;
          return { key: name, label, status: 'pass', version };
        }
      }
    } catch { /* A broken executable is actionable as a missing dependency. */ }
    return { key: name, label, status: 'warn', detail: 'Executable unavailable on PATH.',
      installCmd: 'npm install -g ' + pkg + '@latest' };
  }), probeCdp(config.cdpEndpoint, signal).then(version => version
    ? { key: 'cdp', label: 'CDP', status: 'pass', version }
    : { key: 'cdp', label: 'CDP', status: 'fail', detail: 'No Chromium CDP response at ' + config.cdpEndpoint,
      ...(config.devCommand && { installCmd: config.devCommand }) })]);
  const first = config.preferCliOverMcp ? 'playwright-cli' : 'chrome-devtools-mcp';
  const second = config.preferCliOverMcp ? 'chrome-devtools-mcp' : 'playwright-cli';
  const backend = [first, second].find(name => available[name]);
  if (!backend) checks.push({ key: 'backend', label: 'Capture backend', status: 'fail', detail: 'Install either supported backend.' });
  return { backend, tool: available[backend], checks };
}

export async function doctor(values, options) {
  try {
    const { checks } = await inspect(normalizeConfig(values), options);
    return checks;
  } catch (error) {
    if (!(error instanceof VerifyError)) throw error;
    return [{ key: 'config', label: 'Configuration', status: 'fail', detail: error.message }];
  }
}

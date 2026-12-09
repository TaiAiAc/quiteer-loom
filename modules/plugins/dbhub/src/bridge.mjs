import { constants, accessSync, mkdirSync, readFileSync, statSync, mkdtempSync, rmSync, rmdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { defaultTimeoutMs, dsnStatus, redactSchema, validTimeout } from './config.mjs';

const require = createRequire(new URL('../../../toolchain/package.json', import.meta.url));
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');
const { PluginError } = await import(pathToFileURL(require.resolve('@shadow/protocol')).href);
// Resolve alongside the daemon, including when plugins are bundled as sibling resources.
const launcher = fileURLToPath(new URL('./launch.mjs', import.meta.url));
export const version = '2.1.0';

// Client.connect starts closing asynchronously on handshake failure. Wait for
// that same close before releasing the cache directory, especially on Windows.
class BridgeTransport extends StdioClientTransport {
  close() {
    this.closing ??= super.close();
    return this.closing;
  }
}

function runtimeDir(cachePath) {
  return path.join(cachePath, 'runtime');
}

function dbhubEntry(cachePath) {
  const pkg = path.join(runtimeDir(cachePath), 'node_modules', '@bytebase', 'dbhub');
  const entry = path.join(pkg, 'dist', 'index.js');
  try {
    if (JSON.parse(readFileSync(path.join(pkg, 'package.json'), 'utf8')).version === version
      && statSync(entry).isFile()) return entry;
  } catch { /* The package is missing or incomplete. */ }
}

function findNpx() {
  const names = process.platform === 'win32' ? ['npx.exe', 'npx.cmd'] : ['npx'];
  return (process.env.PATH ?? '').split(path.delimiter).filter(path.isAbsolute).some(dir =>
    names.some(name => {
      try {
        const file = path.join(dir, name);
        accessSync(file, constants.X_OK);
        return statSync(file).isFile();
      } catch {
        return false;
      }
    }),
  );
}

function installCommand(cachePath) {
  const dir = runtimeDir(cachePath);
  const quoted = process.platform === 'win32'
    ? "'" + dir.replaceAll("'", "''") + "'"
    : "'" + dir.replaceAll("'", "'\\''") + "'";
  return 'npm --prefix ' + quoted + ' install --no-save --package-lock=false @bytebase/dbhub@' + version;
}

function nodeSupported() {
  const [major, minor] = process.versions.node.split('.').map(Number);
  return major > 22 || (major === 22 && minor >= 5);
}

export async function doctor(ctx) {
  const status = dsnStatus(ctx.config);
  const hasRuntime = Boolean(dbhubEntry(ctx.cachePath));
  if (!hasRuntime) mkdirSync(runtimeDir(ctx.cachePath), { mode: 0o700, recursive: true });
  return [
    findNpx() ? { key: 'npx', label: 'npx', status: 'pass' } : {
      key: 'npx', label: 'npx', status: 'fail', detail: 'Install Node.js with npm and npx on PATH.',
      installCmd: process.platform === 'win32' ? 'winget install OpenJS.NodeJS.LTS' : 'nvm install --lts',
    },
    nodeSupported() ? { key: 'node', label: 'Node.js', status: 'pass', version: process.versions.node } : {
      key: 'node', label: 'Node.js', status: 'fail', detail: 'DBHub requires Node.js 22.5 or newer.',
    },
    hasRuntime ? { key: 'dbhub', label: '@bytebase/dbhub', status: 'pass', version } : {
      key: 'dbhub', label: '@bytebase/dbhub', status: 'fail',
      detail: 'Install the pinned DBHub version into the runtime directory under this plugin cache.',
      installCmd: installCommand(ctx.cachePath),
    },
    { key: 'dsn', label: 'DSN', status: status === 'valid' ? 'pass' : status === 'missing' ? 'warn' : 'fail',
      detail: {
        valid: 'The DSN matches the configured database type.',
        missing: 'Configure the database type and DSN in the plugin drawer.',
        invalid: 'Enter a valid DSN matching the configured database type.',
        'sqlite-missing': 'Select an existing SQLite database file.',
      }[status] },
    validTimeout(ctx.config.queryTimeoutMs ?? defaultTimeoutMs)
      ? { key: 'timeout', label: 'Query timeout', status: 'pass' }
      : { key: 'timeout', label: 'Query timeout', status: 'fail', detail: 'Enter an integer from 1 to 120000 milliseconds.' },
  ];
}

export function buildBridgeArgs(entry, timeoutMs, configPath) {
  return [launcher, '--readonly', entry, String(timeoutMs), configPath];
}

export async function probeSchema(ctx, input = {}) {
  const timeout = ctx.config.queryTimeoutMs ?? defaultTimeoutMs;
  if (dsnStatus(ctx.config) !== 'valid' || !validTimeout(timeout)) {
    throw new PluginError('PLUGIN_CONFIG_INVALID', 'DBHub configuration is incomplete or invalid.');
  }
  const entry = dbhubEntry(ctx.cachePath);
  if (!entry || !nodeSupported()) throw new PluginError('PLUGIN_RUNTIME_UNAVAILABLE', 'Run the DBHub doctor to check runtime dependencies.');
  const directory = mkdtempSync(path.join(ctx.cachePath, 'probe-'));
  const transport = new BridgeTransport({
    command: process.execPath,
    args: buildBridgeArgs(entry, timeout, path.join(directory, 'dbhub.toml')),
    cwd: directory,
    env: { LOOM_DBHUB_DSN: ctx.config.dsn },
    stderr: 'ignore',
    maxBufferSize: 1024 * 1024,
  });
  const client = new Client({ name: 'loom-dbhub', version: '1' });
  const signal = AbortSignal.any([ctx.signal, AbortSignal.timeout(timeout)]);
  let exited = false;
  client.onclose = () => { exited = true; };
  try {
    await client.connect(transport, { signal, timeout });
    const response = await client.callTool({
      name: 'search_objects',
      arguments: {
        object_type: input.objectType ?? 'table', pattern: input.pattern ?? '%',
        detail_level: 'names', limit: 100,
      },
    }, undefined, { signal, timeout });
    if (response.isError) throw new Error();
    const data = response.structuredContent ?? JSON.parse(response.content?.[0]?.text ?? '{}');
    if (data.success !== true || !Array.isArray(data.data?.results)) throw new Error();
    return redactSchema(data.data, ctx.config.dsn);
  } catch {
    if (signal.aborted) throw new PluginError('PLUGIN_TIMEOUT', 'DBHub Schema probe timed out.');
    if (exited || !transport.pid) throw new PluginError('PLUGIN_PROCESS_EXIT', 'DBHub exited before completing the Schema probe.');
    throw new PluginError('PLUGIN_CALL_FAILED', 'DBHub could not complete the Schema probe.');
  } finally {
    await transport.close().catch(() => {});
    try { rmSync(path.join(directory, 'dbhub.toml'), { force: true }); } catch { /* Allow cache clear to clean up. */ }
    try { rmdirSync(directory); } catch { /* Allow cache clear to clean up. */ }
  }
}

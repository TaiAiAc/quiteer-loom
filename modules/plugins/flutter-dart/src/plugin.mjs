import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { capture, executable, FlutterError, probeMcp } from './sdk.mjs';
import { inspectSession } from './vm.mjs';

const requireToolchain = createRequire(new URL('../../../toolchain/package.json', import.meta.url));
const manifest = JSON.parse(fs.readFileSync(new URL('../plugin.json', import.meta.url), 'utf8'));
const codexInstall = 'codex plugin marketplace add flutter/agent-plugins && codex plugin add dart-flutter@dart-flutter';
const claudeInstall = 'claude plugin install dart-and-flutter@anthropic-plugin-directory --scope user';
const sdkInstall = {
  win32: 'git clone --branch stable --depth 1 https://github.com/flutter/flutter.git "$env:LOCALAPPDATA\\flutter"',
  darwin: 'brew install --cask flutter',
  linux: 'sudo snap install flutter --classic',
};

export function configValues(values) {
  const config = Object.create(null);
  for (const { key, type, default: fallback } of manifest.configSchema) {
    const value = Object.hasOwn(values, key) ? values[key] : fallback;
    if (value === undefined) continue;
    if (typeof value !== type) throw new FlutterError('PLUGIN_CONFIG_INVALID', 'Invalid Flutter plugin setting: ' + key);
    config[key] = typeof value === 'string' ? value.trim() : value;
  }
  config.flutterBin ||= 'flutter';
  config.targetDeviceId ||= undefined;
  config.vmServiceUri ||= undefined;
  return config;
}

function sdkPaths(context, resolve) {
  const flutter = () => resolve(context.config.flutterBin, context.projectRoot);
  const dart = () => {
    let preferredDir;
    try { preferredDir = path.dirname(flutter()); } catch (error) {
      if (error.code !== 'SDK_NOT_FOUND') throw error;
    }
    return resolve('dart', context.projectRoot, preferredDir);
  };
  return { flutter, dart };
}

function compareText(a, b) {
  return a < b ? -1 : Number(a > b);
}

export async function devices(context, run = capture, resolve = executable) {
  const flutter = sdkPaths(context, resolve).flutter();
  const { stdout } = await run(flutter, ['devices', '--machine'], context.cachePath);
  let items;
  try {
    // Flutter can print first-run setup notices before the machine-readable array.
    const start = stdout.search(/^\s*\[/m);
    if (start !== -1) items = JSON.parse(stdout.slice(start).trim());
  } catch { /* The format error is handled below. */ }
  if (!Array.isArray(items) || items.some(item => typeof item?.id !== 'string' || typeof item?.name !== 'string')) {
    throw new FlutterError('DEVICES_BAD_RESPONSE', 'Flutter did not return a valid machine-readable device list.');
  }
  const sorted = items.toSorted((a, b) => compareText(a.id, b.id) || compareText(a.name, b.name));
  const { targetDeviceId } = context.config;
  return {
    devices: sorted,
    targetDeviceId: targetDeviceId ?? null,
    targetAvailable: targetDeviceId ? sorted.some(device => device.id === targetDeviceId) : null,
  };
}

export function mcpSnippet(context, resolve = executable) {
  const { config } = context;
  const command = config.flutterBin === 'flutter' ? 'dart' : sdkPaths(context, resolve).dart();
  const args = config.autoHotReload ? ['mcp-server'] : ['mcp-server', '--disable', 'hot_reload'];
  const server = { command, args };
  return {
    codex: '[mcp_servers.dart]\ncommand = ' + JSON.stringify(command) + '\nargs = ' + JSON.stringify(args) + '\n',
    claudeCode: { mcpServers: { dart: server } },
    cursor: { mcpServers: { dart: server } },
    vscode: { servers: { dart: { type: 'stdio', ...server } } },
    gemini: { mcpServers: { dart: server } },
    officialPlugin: { repository: 'https://github.com/flutter/agent-plugins', codexInstall, claudeInstall },
    attach: 'Run flutter run --print-dtd explicitly, then select its DTD URI in the Dart MCP client. For Loom CLI use the VM Service URI.',
  };
}

function agentPluginCheck() {
  const candidates = [
    [path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'config.toml'),
      text => requireToolchain('smol-toml').parse(text)?.plugins?.['dart-flutter@dart-flutter']?.enabled === true, 'Codex'],
    [path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'settings.json'),
      text => JSON.parse(text)?.enabledPlugins?.['dart-and-flutter@anthropic-plugin-directory'] === true, 'Claude Code'],
  ];
  const enabled = [];
  let unreadable = false;
  for (const [file, isEnabled, client] of candidates) {
    try {
      if (isEnabled(fs.readFileSync(file, 'utf8'))) enabled.push(client);
    } catch (error) {
      if (error.code !== 'ENOENT') unreadable = true;
    }
  }
  if (enabled.length) return { status: 'pass', detail: 'Enabled in user settings: ' + enabled.join(', ') };
  return {
    status: 'warn', installCmd: codexInstall,
    detail: unreadable ? 'Could not verify the official plugin in Codex or Claude Code user settings.'
      : 'The official plugin is not enabled in Codex or Claude Code user settings. Other clients can use the Dart MCP snippet.',
  };
}

async function check(key, label, action, onFailure) {
  try {
    return { key, label, ...await action() };
  } catch (error) {
    if (!(error instanceof FlutterError)) throw error;
    return { key, label, status: 'fail', detail: error.message, ...onFailure };
  }
}

export async function doctor(context, options = {}) {
  const { run = capture, probe = probeMcp, resolve = executable, checkAgent = agentPluginCheck,
    session = inspectSession, platform = process.platform } = options;
  const sdk = sdkPaths(context, resolve);
  const installCmd = sdkInstall[platform];
  const version = (kind, pattern) => async () => {
    const { stdout, stderr } = await run(sdk[kind](), ['--version'], context.cachePath);
    const found = (stdout + '\n' + stderr).match(pattern)?.[1];
    if (!found) throw new FlutterError('SDK_BAD_RESPONSE', 'Could not read the SDK version.');
    return { status: 'pass', version: found };
  };
  const flutter = await check('flutter', 'Flutter SDK', version('flutter', /^Flutter\s+(\S+)/m), { installCmd });
  const dart = await check('dart', 'Dart SDK', version('dart', /^Dart SDK version:\s*(\S+)/m), { installCmd });
  const checks = await Promise.all([
    check('devices', 'Flutter devices', async () => {
      const result = await devices(context, run, resolve);
      const detail = result.devices.length + ' device(s) found.';
      if (result.targetAvailable === false) return { status: 'warn', detail: detail + ' The configured device is unavailable.' };
      return { status: result.devices.length ? 'pass' : 'warn', detail };
    }, flutter.status === 'fail' ? { status: 'warn', installCmd } : undefined),
    check('dartMcp', 'Dart MCP handshake', async () => {
      const info = await probe(sdk.dart(), context.cachePath);
      return { status: 'pass', detail: 'Initialized MCP and found get_runtime_errors.',
        version: typeof info.version === 'string' && info.version.trim() ? info.version : undefined };
    }, { installCmd }),
    check('agentPlugin', 'Official Flutter agent plugin', checkAgent),
    check('session', 'VM Service', async () => {
      if (!context.config.vmServiceUri) return { status: 'warn', detail: 'Set vmServiceUri to inspect a running session.' };
      const result = await session(context.config.vmServiceUri, false, context.config.targetDeviceId);
      return { status: 'pass', detail: 'Connected to the VM Service. ' + result.isolates.length + ' isolate(s) found.' };
    }),
  ]);
  return [flutter, dart, ...checks];
}

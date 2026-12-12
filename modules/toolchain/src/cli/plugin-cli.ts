import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { PluginError } from '@shadow/protocol';
import type { PluginCommandName, PluginCommandResult } from '@shadow/protocol';
import { IpcClient } from '../ipc/client.js';
import { pluginFailure } from '../plugins/market.js';
import { ShadowWorkspace } from '../workspace/shadow-workspace.js';

const aliases = new Map<string, PluginCommandName>([
  ['sentry_list_issues', 'plugin_sentry'], ['sentry_get_crash_packet', 'plugin_sentry'],
  ['sentry_release_regressions', 'plugin_sentry'],
  ['schema', 'plugin_schema'],
  ['list', 'plugin_list'], ['doctor', 'plugin_doctor'],
  ['enable', 'plugin_enable'], ['disable', 'plugin_disable'],
  ['config get', 'plugin_config_get'], ['config set', 'plugin_config_set'],
  ['cache clear', 'plugin_cache_clear'], ['status', 'plugin_status'],
  ['logs', 'plugin_logs'], ['restart', 'plugin_restart'], ['recover', 'plugin_recover'],
]);

export function parsePluginArgs(argv: string[]) {
  const args = [...argv];
  let action = args.shift();
  if (action && ['graphify', 'context7', 'flutter-dart', 'web-electron-verify'].includes(action)) {
    const project = args.indexOf('--project');
    const projectRoot = project < 0 ? process.cwd() : args.splice(project, 2)[1];
    if (!projectRoot || projectRoot.startsWith('--') || args.includes('--project')) {
      throw new PluginError('INVALID_PLUGIN_REQUEST', 'Invalid --project.');
    }
    return { projectRoot, fromStdin: false, params: { command: 'plugin_cli' as const, id: action,
      args: args.filter(arg => arg !== '--json'), value: undefined as string | undefined } };
  }
  if (action === 'sentry-observability') {
    const task = args.shift();
    action = task && ['list_issues', 'get_crash_packet', 'release_regressions'].includes(task) ? 'sentry_' + task : undefined;
  }
  if (action === 'dbhub' && args[0] === 'schema') {
    action = args.shift();
    args.unshift('dbhub');
  }
  const command = aliases.get(action === 'config' || action === 'cache' ? action + ' ' + args.shift() : action ?? '');
  const invalid = () => new PluginError('INVALID_PLUGIN_REQUEST',
    'Usage: loom plugin sentry_list_issues|sentry_get_crash_packet|sentry_release_regressions [filters] --json, or loom plugin list|schema|doctor|enable|disable|config get|config set|cache clear|status|logs|restart|recover [id] [--project dir] --json');
  if (!command) throw invalid();
  const id = command === 'plugin_sentry' ? 'sentry-observability' : command === 'plugin_list' || command === 'plugin_status' ? undefined : args.shift();
  if (id?.startsWith('-') || (id === undefined && command !== 'plugin_list' && command !== 'plugin_status')) throw invalid();

  const flags = new Map<string, string>();
  const allowed = new Set(['--project', '--json']);
  if (command === 'plugin_config_set') {
    allowed.add('--key');
    allowed.add('--value');
    allowed.add('--stdin');
  }
  const sentryFlags = action === 'sentry_get_crash_packet' ? ['issue-id'] : action === 'sentry_release_regressions'
    ? ['release', 'environment'] : ['status', 'environment', 'release', 'sort'];
  if (command === 'plugin_sentry') for (const flag of sentryFlags) allowed.add('--' + flag);
  if (command === 'plugin_schema') {
    allowed.add('--object-type');
    allowed.add('--pattern');
  }
  if (command === 'plugin_enable') allowed.add('--switch');
  if (command === 'plugin_logs') allowed.add('--tail');
  while (args.length) {
    const flag = args.shift()!;
    if (!allowed.has(flag) || flags.has(flag)) throw invalid();
    const value = ['--json', '--stdin', '--switch'].includes(flag) ? '' : args.shift();
    if (value === undefined || (flag !== '--value' && flag !== '--json' && flag !== '--stdin' && flag !== '--switch' && (!value || value.startsWith('--')))) throw invalid();
    flags.set(flag, value);
  }
  const key = flags.get('--key');
  const value = flags.get('--value');
  const fromStdin = flags.has('--stdin');
  const secret = (id === 'dbhub' && key === 'dsn') || (id === 'sentry-observability' && key === 'authToken');
  if (command === 'plugin_config_set' && (!key ||
    (secret ? !fromStdin || value !== undefined : fromStdin || value === undefined))) throw invalid();
  const tail = flags.get('--tail');
  if (tail !== undefined && !/^\d+$/.test(tail)) throw invalid();
  return {
    projectRoot: flags.get('--project') ?? process.cwd(),
    fromStdin,
    params: { command, id, ...(flags.has('--switch') && { switchConflicts: true }), ...(command === 'plugin_sentry' && { action, input: Object.fromEntries(
      sentryFlags.filter(flag => flags.has('--' + flag)).map(flag => [flag === 'issue-id' ? 'issueId' : flag, flags.get('--' + flag)])) }), key, value, textValue: value !== undefined, tail: tail === undefined ? undefined : Number(tail),
      objectType: flags.get('--object-type'), pattern: flags.get('--pattern') },
  };
}

export async function connectPluginDaemon(workspace: ShadowWorkspace): Promise<IpcClient> {
  const client = new IpcClient(workspace.paths.socketPath, { timeoutMs: 1_000 });
  if (await client.isDaemonRunning()) return client;
  const child = spawn(process.execPath, [fileURLToPath(new URL('../../dist/cli/daemon-cli.js', import.meta.url)), 'start', '--project', workspace.paths.projectRoot], {
    detached: true, stdio: 'ignore', windowsHide: true,
  });
  let failed = false;
  child.on('error', () => { failed = true; });
  child.unref();
  const deadline = Date.now() + 15_000;
  while (!failed && Date.now() < deadline) {
    await delay(100);
    if (await client.isDaemonRunning()) return client;
  }
  throw new PluginError('PLUGIN_RUNTIME_UNAVAILABLE', 'Could not connect to the workspace daemon.');
}

export async function pluginCli(argv: string[]): Promise<number> {
  let result: PluginCommandResult<PluginCommandName>;
  try {
    const { projectRoot, params, fromStdin } = parsePluginArgs(argv);
    if (!fs.statSync(projectRoot, { throwIfNoEntry: false })?.isDirectory()) {
      throw new PluginError('INVALID_PLUGIN_REQUEST', 'Project directory does not exist.');
    }
    if (fromStdin) {
      let input = '';
      process.stdin.setEncoding('utf8');
      for await (const chunk of process.stdin) {
        input += chunk;
        if (input.length > 16_386) throw new PluginError('PLUGIN_CONFIG_INVALID', 'Secret exceeds the input limit.');
      }
      params.value = input.replace(/\r?\n$/, '');
    }
    const client = await connectPluginDaemon(new ShadowWorkspace(projectRoot));
    result = await client.call('plugin_command', params, 310_000);
  } catch (error) {
    result = pluginFailure(error);
  }
  console.log(JSON.stringify(result));
  return result.ok ? 0 : 1;
}

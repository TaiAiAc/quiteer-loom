#!/usr/bin/env node
import { spawnSync, execSync } from 'node:child_process';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ShadowToolchainDaemon } from '../daemon/daemon.js';
import { IpcClient } from '../ipc/client.js';
import { resolvePluginDir } from '../tools/sources-registry.js';
import { ShadowWorkspace } from '../workspace/shadow-workspace.js';
import { currentHistoryCaller, projectContext, traceOperation } from '../../runtime/operation-history.mjs';
import { PluginError } from '@shadow/protocol';
import { configureDeepSeek, loadAiHarness, requireHarnessPlugin } from '../plugins/ai-harness-adapter.js';
import { parse as parseToml } from 'smol-toml';
import { externalMcpServers } from './external-mcp.js';
import { cliWorkspaces, runHistoryCli } from './history.js';

type CliCommand = 'start' | 'stop' | 'status' | 'setup' | 'ui' | 'doctor' | 'feishu';

interface ParsedCliArgs {
  command: CliCommand;
  subArg?: string;
  projectRoot: string;
  cacheDir?: string;
  noLint: boolean;
  noTypecheck: boolean;
  disableFlag?: string;
  externalMcp?: string[];
}

function parseArgs(argv: string[]): ParsedCliArgs {
  const implicitStart = !argv[0] || ['--project', '--cache-dir', '--no-lint', '--no-typecheck'].includes(argv[0]);
  const command = implicitStart ? 'start' : argv[0];
  if (!['start', 'stop', 'status', 'setup', 'ui', 'doctor', 'feishu'].includes(command)) {
    throw new Error(`未知的工作台命令：${command}`);
  }
  let subArg: string | undefined;
  let projectRoot = process.cwd();
  let cacheDir: string | undefined;
  let noLint = false;
  let noTypecheck = false;
  let disableFlag: string | undefined;
  let externalMcp: string[] | undefined;

  for (let i = implicitStart ? 0 : 1; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--project' && argv[i + 1]) {
      projectRoot = argv[++i];
    } else if (arg === '--cache-dir' && argv[i + 1]) {
      cacheDir = argv[++i];
    } else if (arg === '--no-lint') {
      noLint = true;
    } else if (arg === '--no-typecheck') {
      noTypecheck = true;
    } else if (arg.startsWith('--disable=')) {
      disableFlag = arg;
    } else if (arg.startsWith('--external-mcp=')) {
      externalMcp = arg.slice('--external-mcp='.length).split(',').filter(Boolean);
    } else if (!arg.startsWith('-') && !subArg) {
      subArg = arg;
    }
  }

  return { command: command as CliCommand, subArg, projectRoot, cacheDir, noLint, noTypecheck, disableFlag, externalMcp };
}

function writeWithBackup(filePath: string, content: string, expected?: string | null): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const temporary = filePath + '.loom-' + randomUUID();
  try {
    const mode = fs.statSync(filePath, { throwIfNoEntry: false })?.mode;
    fs.writeFileSync(temporary, content, { flag: 'wx', mode: mode === undefined ? 0o600 : mode & 0o777 });
    if (expected !== undefined && expected !== (fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : null)) {
      throw new Error('配置刚被更新，请重试：' + filePath);
    }
    if (fs.existsSync(filePath)) {
      const ts = Math.floor(Date.now() / 1000);
      fs.copyFileSync(filePath, `${filePath}.bak.${ts}-${randomUUID()}`, fs.constants.COPYFILE_EXCL);
    }
    fs.renameSync(temporary, filePath);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

async function runHeadlessSetup(projectRoot: string, target = 'all', disableFlag?: string, cacheDir?: string): Promise<void> {
  requireHarnessPlugin(projectRoot, cacheDir);
  const { assertExternalConfig, editConfig } = await loadAiHarness();
  const writeConfig = (...args: Parameters<typeof writeWithBackup>) => {
    assertExternalConfig(projectRoot, args[0]);
    writeWithBackup(...args);
  };
  const home = os.homedir();
  const claudeDir = process.env.CLAUDE_CONFIG_DIR || path.join(home, '.claude');
  const codexHome = process.env.CODEX_HOME || path.join(home, '.codex');
  const dshHome = process.env.DSH_HOME || path.join(home, '.dsh');
  const agents =
    target === 'all'
      ? ['claude-code', 'antigravity', 'codex', 'cursor', 'deepseek'].filter((id) => {
          if (id === 'claude-code') return fs.existsSync(claudeDir) || fs.existsSync(path.join(home, '.claude.json'));
          if (id === 'deepseek') return fs.existsSync(dshHome);
          if (id === 'codex') return fs.existsSync(codexHome);
          const dirMap: Record<string, string> = {
            antigravity: '.gemini',
            cursor: '.cursor',
          };
          return fs.existsSync(path.join(home, dirMap[id]));
        })
      : [target];

  const effectiveAgents = agents.length > 0 ? agents : ['claude-code', 'antigravity', 'codex', 'cursor'];
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const bundledMcpServer = path.resolve(currentDir, '../mcp/server.js');
  const hasBundledMcp = fs.existsSync(bundledMcpServer);
  const mcpCommand = hasBundledMcp ? process.execPath : 'shadow-mcp';
  const mcpPrefix = hasBundledMcp ? [bundledMcpServer] : [];

  const buildMcpObj = (agent: string) => ({
    mcpServers: {
      'shadow-toolchain': {
        command: mcpCommand,
        args: [...mcpPrefix, '--project', projectRoot, '--agent', agent, ...(disableFlag ? [disableFlag] : [])],
      },
      ...externalMcpServers(),
    },
  });

  const buildHooksObj = (agent: string, preMatcher: string, postMatcher: string) => ({
    hooks: {
      ...(['claude-code', 'codex'].includes(agent) ? { UserPromptSubmit: [{ hooks: [{ type: 'command', command: `shadow-check source-prompt --agent ${agent}`, timeout: 310 }] }] } : {}),
      SessionStart: [{ hooks: [{ type: 'command', command: `shadow-check bootstrap --agent ${agent}` }] }],
      PreToolUse: [{ matcher: preMatcher, hooks: [{ type: 'command', command: `shadow-check guard --agent ${agent}` }] }],
      PostToolUse: [{ matcher: postMatcher, hooks: [{ type: 'command', command: `shadow-check --fresh --agent ${agent}` }] }],
    },
  });

  function outsideProject(file: string) {
    let ancestor = path.resolve(file);
    while (!fs.lstatSync(ancestor, { throwIfNoEntry: false })) ancestor = path.dirname(ancestor);
    const resolved = path.join(fs.realpathSync(ancestor), path.relative(ancestor, path.resolve(file)));
    const rel = path.relative(projectRoot, resolved);
    if (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel)) throw new Error('客户端配置位于宿主项目内：' + file);
    return resolved;
  }

  let claudeProfile = path.join(process.env.CLAUDE_CONFIG_DIR || home, '.claude.json');
  if (effectiveAgents.some(agent => agent === 'claude' || agent === 'claude-code')) {
    claudeProfile = outsideProject(claudeProfile);
  }
  if (effectiveAgents.includes('codex')) {
    for (const name of ['config.toml', 'hooks.json']) outsideProject(path.join(codexHome, name));
  }
  const written: string[] = [];
  for (const agent of effectiveAgents) {
    if (agent === 'deepseek') {
      const result = await configureDeepSeek(projectRoot, disableFlag, cacheDir);
      written.push(...result.written);
      console.log(result.launchCommand);
    } else if (agent === 'claude-code' || agent === 'claude') {
      const p1 = outsideProject(path.join(claudeDir, 'settings.json'));
      const p2 = claudeProfile;
      const before = fs.existsSync(p2) ? fs.readFileSync(p2, 'utf8') : null;
      const profile = JSON.parse(before ?? '{}');
      if (!profile || typeof profile !== 'object' || Array.isArray(profile)
        || (profile.mcpServers !== undefined && (!profile.mcpServers || typeof profile.mcpServers !== 'object' || Array.isArray(profile.mcpServers)))) {
        throw new Error('Claude 用户配置的 mcpServers 格式无效。');
      }
      const beforeHooks = fs.existsSync(p1) ? fs.readFileSync(p1, 'utf8') : null;
      const groups = buildHooksObj('claude-code', 'Bash|Edit|Write|MultiEdit', 'Edit|Write|MultiEdit').hooks;
      const desired = Object.fromEntries(Object.entries(groups).map(([event, rows]) => [event, rows[0]]));
      const hooks = editConfig('hooks', beforeHooks ?? '', desired, desired);
      if (hooks.conflicts.length) throw new Error('已有其他 Loom Hook：' + hooks.conflicts.join(', '));
      profile.mcpServers ??= {};
      for (const [name, server] of Object.entries(buildMcpObj('claude-code').mcpServers)) {
        const current = profile.mcpServers[name];
        if (name !== 'shadow-toolchain' && current !== undefined) continue;
        if (current !== undefined && (!current || typeof current !== 'object' || Array.isArray(current)
          || current.url !== undefined || (current.type !== undefined && current.type !== 'stdio'))) {
          throw new Error('同名 MCP 配置冲突：' + name);
        }
        profile.mcpServers[name] = { ...current, ...server };
      }
      const after = JSON.stringify(profile, null, 2);
      if (hooks.text !== beforeHooks) writeConfig(p1, hooks.text, beforeHooks);
      if (after !== before) writeConfig(p2, after, before);
      written.push(p1, p2);
    } else if (agent === 'antigravity' || agent === 'agy') {
      const p1 = path.join(home, '.gemini', 'config', 'mcp_config.json');
      const p2 = path.join(home, '.gemini', 'config', 'hooks.json');
      writeConfig(p1, JSON.stringify(buildMcpObj('antigravity'), null, 2));
      writeConfig(
        p2,
        JSON.stringify(
          buildHooksObj(
            'antigravity',
            'Bash|run_command|Edit|Write|MultiEdit|edit_file|write_file|replace_file_content|write_to_file',
            'Edit|Write|MultiEdit|edit_file|write_file|replace_file_content|write_to_file',
          ),
          null,
          2,
        ),
      );
      written.push(p1, p2);
    } else if (agent === 'codex') {
      const p1 = path.join(codexHome, 'config.toml');
      const p2 = path.join(codexHome, 'hooks.json');
      const beforeToml = fs.existsSync(p1) ? fs.readFileSync(p1, 'utf8') : null;
      const beforeHooks = fs.existsSync(p2) ? fs.readFileSync(p2, 'utf8') : null;
      let toml = beforeToml ?? '';
      const existing = parseToml(toml).mcp_servers;
      if (existing !== undefined && (!existing || typeof existing !== 'object' || Array.isArray(existing))) {
        throw new Error('Codex mcp_servers 应为表。');
      }
      for (const [name, server] of Object.entries(buildMcpObj('codex').mcpServers)) {
        if (existing && Object.hasOwn(existing, name)) {
          if (name === 'shadow-toolchain') {
            const installed = (existing as Record<string, { command?: string; args?: string[] }>)[name];
            if (installed?.command !== server.command || JSON.stringify(installed?.args) !== JSON.stringify(server.args)) {
              throw new Error('请使用 shadow-check setup codex 更新已有的 Loom MCP 配置。');
            }
          }
          continue;
        }
        toml += `\n[mcp_servers.${name}]\ncommand = ${JSON.stringify(server.command)}\nargs = ${JSON.stringify(server.args)}\n`;
      }
      parseToml(toml);
      const groups = buildHooksObj('codex', 'shell|exec_command|apply_patch|Bash|Edit|Write|MultiEdit', 'apply_patch|Edit|Write|MultiEdit').hooks;
      const desired = Object.fromEntries(Object.entries(groups).map(([event, entries]) => [event, entries[0]]));
      const hooks = editConfig('hooks', beforeHooks ?? '', desired, desired);
      if (hooks.conflicts.length) throw new Error('已有其他 Loom Hook：' + hooks.conflicts.join(', '));
      if (toml !== beforeToml) writeConfig(p1, toml, beforeToml);
      if (hooks.text !== beforeHooks) writeConfig(p2, hooks.text, beforeHooks);
      written.push(p1, p2);
    } else if (agent === 'cursor') {
      const p1 = path.join(home, '.cursor', 'mcp.json');
      const p2 = path.join(home, '.cursor', 'hooks.json');
      writeConfig(p1, JSON.stringify(buildMcpObj('cursor'), null, 2));
      writeConfig(p2, JSON.stringify(buildHooksObj('cursor', 'Bash|Edit|Write|MultiEdit', 'Edit|Write|MultiEdit'), null, 2));
      written.push(p1, p2);
    }
  }
  console.log(`[shadow-daemon setup] Configured ${effectiveAgents.join(', ')} for ${projectRoot}:`);
  for (const f of written) console.log(`  ✓ ${f}`);
}

async function main(): Promise<void> {
  if (process.argv[2] === 'plugin') {
    const { pluginCli } = await import('./plugin-cli.js');
    process.exitCode = await pluginCli(process.argv.slice(3));
    return;
  }
  if (process.argv[2] === 'external-mcp') {
    console.log(JSON.stringify(externalMcpServers()));
    return;
  }
  if (process.argv[2] === 'harness') {
    const { configureHarness } = await import('../plugins/ai-harness-adapter.js');
    const args = process.argv.slice(3);
    const project = args.indexOf('--project');
    if (project >= 0 && (args[project + 1] === undefined || args[project + 1].startsWith('--'))) throw new Error('--project 缺少目录参数。');
    const sidecar = args.indexOf('--sidecar');
    const action = (args[0] ?? 'status') as Parameters<typeof configureHarness>[0];
    const report = await configureHarness(action, project < 0 ? undefined : args[project + 1], sidecar < 0 ? 'shadow-check' : args[sidecar + 1],
      args.find(a => a.startsWith('--disable='))?.slice(10).split(',').filter(Boolean));
    console.log(JSON.stringify(report));
    return;
  }
  if (process.argv[2] === 'feishu-tasks') {
    const { feishuTasksCli } = await import('./feishu-tasks-cli.js');
    process.exitCode = await feishuTasksCli(process.argv.slice(3));
    return;
  }
  if (process.argv[2] === 'history') return runHistoryCli(process.argv.slice(3));
  if (process.argv[2] === 'workspaces') return cliWorkspaces(process.argv.slice(3));
  const args = parseArgs(process.argv.slice(2));

  if (args.command === 'setup') {
    if (!fs.statSync(args.projectRoot, { throwIfNoEntry: false })?.isDirectory()) throw new Error('项目目录无效：' + args.projectRoot);
    args.projectRoot = fs.realpathSync(args.projectRoot);
    if (['deepseek', 'dsh', 'deepseek-harness'].includes(args.subArg ?? '')) {
      const configure = () => configureDeepSeek(args.projectRoot, args.disableFlag, args.cacheDir, args.externalMcp);
      const result = process.env.QUITEER_SETUP_TRACKED === '1' ? await configure()
        : await traceOperation(projectContext(args.projectRoot, args.cacheDir), '配置 AI 工具', 'deepseek', configure);
      console.log(process.argv.includes('--json') ? JSON.stringify(result) : result.launchCommand);
      return;
    }
    await traceOperation(projectContext(args.projectRoot, args.cacheDir), '配置 AI 工具', args.subArg ?? 'all', () =>
      runHeadlessSetup(args.projectRoot, args.subArg ?? 'all', args.disableFlag, args.cacheDir));
    process.exit(0);
  }

  if (args.command === 'ui') {
    const executable = process.platform === 'win32' ? 'shadow-check.exe' : 'shadow-check';
    const install = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
    const candidates = [path.join(install, executable), path.resolve(install, '../MacOS', executable),
      path.resolve(install, 'target/release', executable)];
    const child = spawnSync(candidates.find(file => fs.existsSync(file)) || executable, ['ui', ...process.argv.slice(3)], { stdio: 'inherit' });
    if (child.error) throw child.error;
    process.exitCode = child.status ?? 1;
    return;
  }

  if (args.command === 'doctor') {
    execSync('node scripts/doctor.mjs', { stdio: 'inherit' });
    process.exit(0);
  }

  if (args.command === 'feishu') {
    const extraArgs = process.argv.slice(4);
    const sub = args.subArg ?? 'status';
    const commands = new Set(['status', 'login', 'qr-login', 'logout', 'install', 'uninstall', 'list', 'create', 'update', 'delete', 'pull', 'report-back']);
    if (!commands.has(sub)) throw new Error(`未知飞书操作：${sub}`);
    let command = sub === 'status' ? 'auth-status' : sub;
    if (sub === 'login' && !extraArgs.includes('--mode') && !extraArgs.includes('--app-id')) command = 'qr-login';
    if (['list', 'create', 'update', 'delete', 'pull', 'report-back'].includes(command)) {
      const projectIndex = extraArgs.indexOf('--project');
      if (projectIndex !== -1 || process.env.QUITEER_HISTORY_CALLER !== 'desktop') {
        const { connectPluginDaemon } = await import('./plugin-cli.js');
        const { pluginFailure } = await import('../plugins/market.js');
        const { PluginError } = await import('@shadow/protocol');
        const userArgs = [...extraArgs];
        const projectRoot = projectIndex === -1 ? process.cwd() : userArgs.splice(projectIndex, 2)[1];
        try {
          if (!projectRoot || !fs.statSync(projectRoot, { throwIfNoEntry: false })?.isDirectory()) {
            throw new PluginError('INVALID_PLUGIN_REQUEST', 'Project directory does not exist.');
          }
          const inputIndex = userArgs.indexOf('--input');
          const stdin = inputIndex !== -1 && userArgs[inputIndex + 1] === '-' ? fs.readFileSync(0, 'utf8') : undefined;
          const client = await connectPluginDaemon(new ShadowWorkspace(projectRoot));
          const result = await client.call<{ ok: true; result: string } | ReturnType<typeof pluginFailure>>(
            'feishu_table_command', { action: command, args: userArgs, stdin, caller: currentHistoryCaller() }, 310_000,
          );
          if (result.ok) process.stdout.write(result.result);
          else {
            if (userArgs.includes('--json')) console.log(JSON.stringify(result));
            console.error(result.message);
            process.exitCode = 1;
          }
        } catch (error) {
          const failure = pluginFailure(error);
          if (userArgs.includes('--json')) console.log(JSON.stringify(failure));
          console.error(failure.message);
          process.exitCode = 1;
        }
        return;
      }
    }
    const pluginDir = resolvePluginDir('quiteer-plugin-feishu-tables');
    if (!pluginDir) throw new Error('未找到内置飞书表格插件');
    const child = spawnSync(process.execPath, [path.join(pluginDir, 'src', 'cli.mjs'), command, ...extraArgs], { stdio: 'inherit' });
    if (child.error) throw child.error;
    process.exitCode = child.status ?? 1;
    return;
  }

  const workspace = new ShadowWorkspace(args.projectRoot, args.cacheDir);
  const client = new IpcClient(workspace.paths.socketPath);

  if (args.command === 'status') {
    try {
      const health = await client.health();
      console.log(JSON.stringify(health, null, 2));
      process.exit(0);
    } catch {
      console.error(`Shadow Toolchain Daemon is not running for ${workspace.paths.projectRoot}`);
      process.exit(1);
    }
  }

  if (args.command === 'stop') {
    try {
      await client.shutdown();
      console.log(`Stopped Shadow Toolchain Daemon for ${workspace.paths.projectRoot}`);
      process.exit(0);
    } catch {
      console.error(`No running daemon found for ${workspace.paths.projectRoot}`);
      process.exit(1);
    }
  }

  // start
  if (await client.isDaemonRunning()) {
    const health = await client.health();
    console.log(
      `Shadow Toolchain Daemon already running (pid=${health.pid}, socket=${health.socketPath})`,
    );
    process.exit(0);
  }

  const daemon = new ShadowToolchainDaemon({
    projectRoot: args.projectRoot,
    cacheBaseDir: args.cacheDir,
    enableLint: args.noLint ? false : undefined,
    enableTypecheck: args.noTypecheck ? false : undefined,
  });

  // proper-lockfile keeps a killed owner's lease until its 10-second heartbeat expires.
  // Leave stale detection to the lock holder protocol, including simultaneous startups.
  const deadline = Date.now() + 12_000;
  let health;
  for (;;) {
    try {
      health = await daemon.start();
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ELOCKED' || Date.now() >= deadline) throw error;
      if (await client.isDaemonRunning()) return;
      await delay(250);
    }
  }
  console.log(
    `[shadow-daemon] ready pid=${health.pid} hash=${health.projectHash} shadowDir=${health.shadowDir}`,
  );

  const shutdown = async (): Promise<void> => {
    await daemon.stop();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

void main().catch(error => {
  if (error instanceof PluginError && process.argv.includes('--json')) console.log(JSON.stringify({ ok: false, ...error.failure() }));
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});

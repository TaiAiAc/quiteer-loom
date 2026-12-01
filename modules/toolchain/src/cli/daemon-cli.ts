#!/usr/bin/env node
import { execSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ShadowToolchainDaemon } from '../daemon/daemon.js';
import { IpcClient } from '../ipc/client.js';
import { ShadowWorkspace } from '../workspace/shadow-workspace.js';

type CliCommand = 'start' | 'stop' | 'status' | 'setup' | 'ui' | 'doctor' | 'feishu';

interface ParsedCliArgs {
  command: CliCommand;
  subArg?: string;
  projectRoot: string;
  cacheDir?: string;
  noLint: boolean;
  noTypecheck: boolean;
  disableFlag?: string;
  popoutModule?: string;
}

function parseArgs(argv: string[]): ParsedCliArgs {
  const command = ((argv[0] as CliCommand) || 'start');
  let subArg: string | undefined;
  let projectRoot = process.cwd();
  let cacheDir: string | undefined;
  let noLint = false;
  let noTypecheck = false;
  let disableFlag: string | undefined;
  let popoutModule: string | undefined;

  for (let i = 1; i < argv.length; i += 1) {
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
    } else if (arg === '--popout' && argv[i + 1]) {
      popoutModule = argv[++i];
    } else if (!arg.startsWith('-') && !subArg) {
      subArg = arg;
    }
  }

  return { command, subArg, projectRoot, cacheDir, noLint, noTypecheck, disableFlag, popoutModule };
}

function writeWithBackup(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  if (fs.existsSync(filePath)) {
    const ts = Math.floor(Date.now() / 1000);
    fs.copyFileSync(filePath, `${filePath}.bak.${ts}-${randomUUID()}`, fs.constants.COPYFILE_EXCL);
  }
  fs.writeFileSync(filePath, content, 'utf8');
}

function runHeadlessSetup(projectRoot: string, target = 'all', disableFlag?: string): void {
  const home = os.homedir();
  const agents =
    target === 'all'
      ? ['claude-code', 'antigravity', 'codex', 'cursor'].filter((id) => {
          const dirMap: Record<string, string> = {
            'claude-code': '.claude',
            antigravity: '.gemini',
            codex: '.codex',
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
      'chrome-devtools': { command: 'npx', args: ['-y', 'chrome-devtools-mcp@latest'] },
      'windows-mcp': { command: 'uvx', args: ['windows-mcp', 'serve'] },
      peekaboo: { command: 'npx', args: ['-y', '@steipete/peekaboo', 'mcp'] },
    },
  });

  const buildHooksObj = (agent: string, preMatcher: string, postMatcher: string) => ({
    hooks: {
      SessionStart: [{ hooks: [{ type: 'command', command: `shadow-check bootstrap --agent ${agent}` }] }],
      PreToolUse: [{ matcher: preMatcher, hooks: [{ type: 'command', command: `shadow-check guard --agent ${agent}` }] }],
      PostToolUse: [{ matcher: postMatcher, hooks: [{ type: 'command', command: `shadow-check --fresh --agent ${agent}` }] }],
    },
  });

  const written: string[] = [];
  for (const agent of effectiveAgents) {
    if (agent === 'claude-code' || agent === 'claude') {
      const p1 = path.join(home, '.claude', 'settings.json');
      const p2 = path.join(home, '.claude', 'mcp.json');
      writeWithBackup(p1, JSON.stringify(buildHooksObj('claude-code', 'Bash|Edit|Write|MultiEdit', 'Edit|Write|MultiEdit'), null, 2));
      writeWithBackup(p2, JSON.stringify(buildMcpObj('claude-code'), null, 2));
      written.push(p1, p2);
    } else if (agent === 'antigravity' || agent === 'agy') {
      const p1 = path.join(home, '.gemini', 'config', 'mcp_config.json');
      const p2 = path.join(home, '.gemini', 'config', 'hooks.json');
      writeWithBackup(p1, JSON.stringify(buildMcpObj('antigravity'), null, 2));
      writeWithBackup(
        p2,
        JSON.stringify(
          buildHooksObj(
            'antigravity',
            'Bash|Edit|Write|MultiEdit|replace_file_content|write_to_file',
            'Edit|Write|MultiEdit|replace_file_content|write_to_file',
          ),
          null,
          2,
        ),
      );
      written.push(p1, p2);
    } else if (agent === 'codex') {
      const p1 = path.join(home, '.codex', 'config.toml');
      const p2 = path.join(home, '.codex', 'hooks.json');
      const argsList = [...mcpPrefix, '--project', projectRoot, '--agent', 'codex', ...(disableFlag ? [disableFlag] : [])]
        .map((a) => JSON.stringify(a))
        .join(', ');
      const toml = `[mcp_servers.shadow-toolchain]\ncommand = ${JSON.stringify(mcpCommand)}\nargs = [${argsList}]\n\n[mcp_servers.chrome-devtools]\ncommand = "npx"\nargs = ["-y", "chrome-devtools-mcp@latest"]\n`;
      writeWithBackup(p1, toml);
      writeWithBackup(
        p2,
        JSON.stringify(
          buildHooksObj('codex', 'shell|exec_command|apply_patch|Bash|Edit|Write|MultiEdit', 'apply_patch|Edit|Write|MultiEdit'),
          null,
          2,
        ),
      );
      written.push(p1, p2);
    } else if (agent === 'cursor') {
      const p1 = path.join(home, '.cursor', 'mcp.json');
      const p2 = path.join(home, '.cursor', 'hooks.json');
      writeWithBackup(p1, JSON.stringify(buildMcpObj('cursor'), null, 2));
      writeWithBackup(p2, JSON.stringify(buildHooksObj('cursor', 'Bash|Edit|Write|MultiEdit', 'Edit|Write|MultiEdit'), null, 2));
      written.push(p1, p2);
    }
  }
  console.log(`[shadow-daemon setup] Configured ${effectiveAgents.join(', ')} for ${projectRoot}:`);
  for (const f of written) console.log(`  ✓ ${f}`);
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));

  if (args.command === 'setup') {
    runHeadlessSetup(args.projectRoot, args.subArg ?? 'all', args.disableFlag);
    process.exit(0);
  }

  if (args.command === 'ui') {
    if (process.platform === 'darwin' && fs.existsSync('/Applications/Quiteer Loom.app')) {
      spawn('open', ['-a', 'Quiteer Loom'], { detached: true, stdio: 'ignore' }).unref();
      console.log('OK: launched /Applications/Quiteer Loom.app');
      process.exit(0);
    }
    console.log('提示: 若在源码目录可运行 `npm run dev:desktop` 启动桌面工作台，或执行 `shadow-check ui`。');
    process.exit(0);
  }

  if (args.command === 'doctor') {
    execSync('node scripts/doctor.mjs', { stdio: 'inherit' });
    process.exit(0);
  }

  if (args.command === 'feishu') {
    const sessionFile = path.join(os.homedir(), '.config', 'quiteer-loom', 'secrets', 'feishu-session.json');
    if (args.subArg === 'logout') {
      if (fs.existsSync(sessionFile)) fs.unlinkSync(sessionFile);
      console.log('OK: logged out of Feishu');
      process.exit(0);
    }
    if (args.subArg === 'login') {
      execSync('node modules/plugins/feishu-tables/src/oauth-login.mjs', { stdio: 'inherit' });
      process.exit(0);
    }
    console.log(fs.existsSync(sessionFile) ? 'Feishu OAuth: LOGGED_IN' : 'Feishu OAuth: NOT_LOGGED_IN');
    process.exit(0);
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
    enableLint: !args.noLint,
    enableTypecheck: !args.noTypecheck,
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

void main();

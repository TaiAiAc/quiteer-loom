#!/usr/bin/env node
import { ShadowToolchainDaemon } from '../daemon/daemon.js';
import { IpcClient } from '../ipc/client.js';
import { ShadowWorkspace } from '../workspace/shadow-workspace.js';

interface ParsedCliArgs {
  command: 'start' | 'stop' | 'status';
  projectRoot: string;
  cacheDir?: string;
  noLint: boolean;
  noTypecheck: boolean;
}

function parseArgs(argv: string[]): ParsedCliArgs {
  const command = (argv[0] as ParsedCliArgs['command']) || 'start';
  let projectRoot = process.cwd();
  let cacheDir: string | undefined;
  let noLint = false;
  let noTypecheck = false;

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
    }
  }

  return { command, projectRoot, cacheDir, noLint, noTypecheck };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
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

  const health = await daemon.start();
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

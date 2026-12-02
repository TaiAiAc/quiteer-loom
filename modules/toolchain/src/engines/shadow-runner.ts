import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import type { ShadowWorkspacePaths } from '../workspace/shadow-workspace.js';
import { prepareShadowCommand } from './shadow-config.js';

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = (server.address() as net.AddressInfo).port;
      server.close(err => err ? reject(err) : resolve(port));
    });
  });
}

function isolatedCommand(run: string, root: string, cli: string, args: string[], dependencies: string) {
  if (process.platform === 'win32') {
    // Windows filesystem names cannot contain quotes. Double trailing backslashes
    // before a closing quote, including for optional user-supplied mode arguments.
    const quote = (arg: string) => '"' + arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1') + '"';
    const commandLine = [process.execPath, cli, ...args].map(quote).join(' ');
    fs.writeFileSync(path.join(run, 'launch.json'), JSON.stringify({ node: process.execPath, commandLine, cwd: root, dependencies }));
    const script = fileURLToPath(new URL('../../runtime/restricted-run.ps1', import.meta.url));
    const powershell = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
    return [powershell, '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, run];
  }
  if (process.platform === 'linux') return ['bwrap', '--ro-bind', '/', '/', '--proc', '/proc', '--dev', '/dev',
    '--tmpfs', '/dev/shm', '--bind', run, run, '--unshare-pid', '--die-with-parent', '--', process.execPath, cli, ...args];
  if (process.platform === 'darwin') return ['/usr/bin/sandbox-exec', '-p',
    '(version 1)(allow default)(deny file-write*)(allow file-write* (literal "/dev/null")(subpath '+JSON.stringify(run)+'))',
    process.execPath, cli, ...args];
  throw new Error('Shadow execution needs an OS read-only host mount or write sandbox on this platform.');
}

function launch(paths: ShadowWorkspacePaths, dev: boolean, port: number, mode?: string) {
  const run = fs.mkdtempSync(path.join(dev ? paths.runtimeDir : paths.buildDir, 'run-'));
  const { cli, args, dependencies, probe, windowMarker } = prepareShadowCommand(paths.projectRoot, run, dev, port, mode);
  const [cmd, ...argv] = isolatedCommand(run, paths.projectRoot, cli, args, dependencies);
  const child = spawn(cmd, argv, { cwd: paths.projectRoot, detached: process.platform !== 'win32',
    shell: process.platform === 'win32' && /\.(cmd|bat)$/i.test(cmd),
    windowsHide: true,
    stdio: ['ignore','pipe','pipe'], env: { ...process.env, HOME: run, TMPDIR: run,
      XDG_CACHE_HOME: path.join(run,'cache'), XDG_CONFIG_HOME: path.join(run,'config'),
      XDG_DATA_HOME: path.join(run,'data'), XDG_STATE_HOME: path.join(run,'state') } });
  let output = '';
  const append = (s: string) => { output = (output + s).slice(-64000); };
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding('utf8');
    stream.on('data', append);
  }
  const done = new Promise<number>((resolve) => {
    child.once('error', err => { append(err.message); resolve(1); });
    child.once('close', code => resolve(code ?? 1));
  });
  const logs = (lines = 80) => output.trimEnd().split('\n').slice(-Math.max(1,Math.min(500,lines))).join('\n');
  return { child, done, logs, run, port, probe, windowMarker };
}
type Job = ReturnType<typeof launch>;

async function terminate(job: Job) {
  const pid = job.child.pid;
  if (!pid) return;
  if (process.platform === 'win32') {
    execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true });
  } else {
    const signal = (sig: NodeJS.Signals) => {
      try { process.kill(-pid, sig); } catch (err) { if ((err as NodeJS.ErrnoException).code !== 'ESRCH') throw err; }
    };
    signal('SIGTERM');
    await Promise.race([job.done, delay(1000)]);
    signal('SIGKILL');
  }
  await job.done;
}

export class ShadowRunner {
  private buildJob?: Job;
  private devJob?: Job;
  private lastLogs = '';
  private ready = false;
  private closing = false;
  private starting?: Promise<ReturnType<ShadowRunner['logs']>>;
  private stopping?: Promise<void>;
  constructor(private readonly paths: ShadowWorkspacePaths) {}

  async build(mode?: string) {
    if (this.closing || this.buildJob) throw new Error('Build unavailable while building or stopping.');
    const job = this.buildJob = launch(this.paths, false, 0, mode);
    const timer = setTimeout(() => { void terminate(job).catch(() => {}); }, 300_000);
    try {
      const code = await job.done;
      if (code !== 0) throw new Error('Shadow Build failed: ' + job.logs());
      const outDir = path.join(job.run, 'build-out');
      if (!fs.existsSync(outDir)) throw new Error('Build produced no shadow output.');
      return { outDir, compactText: outDir, logs: job.logs() };
    } finally { clearTimeout(timer); this.buildJob = undefined; }
  }

  start() {
    if (this.closing || this.stopping) throw new Error('Shadow Dev is stopping.');
    if (this.starting) return this.starting;
    if (this.devJob && this.ready) return this.logs();
    this.starting = this.startDev().catch(err => { this.lastLogs = String(err); throw err; }).finally(() => { this.starting = undefined; });
    return this.starting;
  }

  private async startDev() {
    const port = await freePort();
    if (this.closing || this.stopping) throw new Error('Start cancelled.');
    const job = this.devJob = launch(this.paths, true, port);
    void job.done.then(() => {
      if (this.devJob === job) { this.lastLogs = job.logs(500); this.devJob = undefined; this.ready = false; }
    });
    const deadline = Date.now() + 60_000;
    while (this.devJob === job && !this.closing && !this.stopping && Date.now() < deadline) {
      if (!job.windowMarker || fs.existsSync(job.windowMarker)) {
        const url = 'http://127.0.0.1:' + port;
        try {
          const res = await fetch(url + job.probe, { signal: AbortSignal.timeout(1500) });
          const token = await res.text();
          if (res.status === 500) {
            await terminate(job);
            throw new Error('Entry compilation failed: ' + token);
          }
          if (res.ok && token === job.probe && this.devJob === job && !this.stopping && !this.closing) { this.ready = true; return this.logs(); }
        } catch (err) {
          if (this.devJob !== job) throw err;
        }
      }
      await delay(120);
    }
    if (this.devJob === job) await terminate(job);
    throw new Error('Shadow Dev did not become ready: ' + job.logs());
  }

  logs(lines = 80) {
    const url = this.ready && this.devJob ? 'http://127.0.0.1:' + this.devJob.port : undefined;
    const logs = this.devJob?.logs(lines) ?? this.lastLogs.split('\n').slice(-lines).join('\n');
    return { state: url ? 'ready' : this.devJob ? 'starting' : 'stopped', url, logs,
      compactText: [url ?? (this.devJob ? 'starting' : 'stopped'), logs].filter(Boolean).join('\n') };
  }

  async stop() {
    if (!this.stopping) {
      this.stopping = (async () => {
        if (this.devJob) await terminate(this.devJob);
        await this.starting?.catch(() => {});
      })().finally(() => { this.stopping = undefined; });
    }
    await this.stopping;
    return this.logs();
  }

  async shutdown() {
    this.closing = true;
    await Promise.all([this.stop(), this.buildJob && terminate(this.buildJob)]);
  }
}

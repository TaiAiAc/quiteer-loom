import { spawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import { PluginError } from '@shadow/protocol';
import type { PluginRuntimeContext } from '@shadow/protocol';

function terminate(child: ChildProcess): void {
  if (!child.pid) return;
  if (process.platform !== 'win32') {
    try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
    return;
  }
  const taskkill = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe');
  const killer = spawn(taskkill, ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
  killer.once('error', () => { child.kill('SIGKILL'); });
  killer.once('exit', code => { if (code !== 0) child.kill('SIGKILL'); });
}

export function runPluginProcess(
  entry: string, args: string[], ctx: PluginRuntimeContext,
  options: {
    env?: NodeJS.ProcessEnv;
    input?: string;
    expectedFailurePrefix?: string;
    reportFailure?: (stderr: string) => void;
  } = {},
): Promise<string> {
  return new Promise((resolve, reject) => {
    ctx.signal.throwIfAborted();
    const child = spawn(process.execPath, [entry, ...args], {
      cwd: ctx.cachePath, detached: process.platform !== 'win32', windowsHide: true,
      env: {
        ...process.env, ...options.env, QUITEER_PLUGIN_CACHE_DIR: ctx.cachePath,
        TMP: ctx.cachePath, TEMP: ctx.cachePath, TMPDIR: ctx.cachePath,
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let length = 0;
    let overflow = false;
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    const stop = () => terminate(child);
    const collect = (target: Buffer[]) => (chunk: Buffer) => {
      if (overflow) return;
      length += chunk.length;
      if (length > 8 * 1024 * 1024) {
        overflow = true;
        stop();
      } else {
        target.push(chunk);
      }
    };
    ctx.signal.addEventListener('abort', stop, { once: true });
    child.stdout.on('data', collect(stdout));
    child.stderr.on('data', collect(stderr));
    child.on('error', () => reject(new PluginError('PLUGIN_PROCESS_EXIT', 'Could not start plugin process.')));
    child.on('close', (code, signal) => {
      ctx.signal.removeEventListener('abort', stop);
      if (ctx.signal.aborted) return reject(new PluginError('PLUGIN_TIMEOUT', 'Plugin invocation timed out.'));
      if (overflow) return reject(new PluginError('PLUGIN_PROCESS_EXIT', 'Plugin exceeded the output limit.'));
      if (code === 0) return resolve(Buffer.concat(stdout).toString('utf8'));
      const diagnostic = Buffer.concat(stderr).toString('utf8');
      if (!signal && options.expectedFailurePrefix &&
        diagnostic.trimEnd().split(/\r?\n/).at(-1)?.startsWith(options.expectedFailurePrefix)) {
        try { options.reportFailure?.(diagnostic); } catch { /* The exit status still determines the outcome. */ }
        return reject(new PluginError('PLUGIN_CALL_FAILED', 'Plugin process reported a failure.'));
      }
      reject(new PluginError('PLUGIN_PROCESS_EXIT', 'Plugin process exited unexpectedly.'));
    });
    child.stdin.on('error', () => { /* The child exit provides the outcome. */ });
    child.stdin.end(options.input);
  });
}

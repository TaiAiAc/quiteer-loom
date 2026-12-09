import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const windows = process.platform === 'win32';
const limit = 2 * 1024 * 1024;
// A market-launched worker already belongs to a process group owned by Loom.
const ownsProcessGroup = !windows && !process.env.QUITEER_PLUGIN_CACHE_DIR;

export class FlutterError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.code = code;
    this.details = details;
  }

  failure() {
    return { ok: false, code: this.code, message: this.message, incomplete: true, ...this.details };
  }
}

export function executable(name, projectRoot, preferredDir) {
  const isPath = path.isAbsolute(name);
  if (!isPath && !/^[\w.-]+$/.test(name)) {
    throw new FlutterError('INVALID_SDK_PATH', 'Use a command name or an absolute SDK executable path.');
  }
  const dirs = isPath ? [''] : [preferredDir, ...process.env.PATH?.split(path.delimiter) ?? []];
  const extensions = windows && !path.extname(name) ? ['.exe', '.bat', '.cmd', ''] : [''];
  for (const dir of dirs) {
    if (!isPath && (!dir || !path.isAbsolute(dir))) continue;
    for (const ext of extensions) {
      const candidate = path.join(dir, name + ext);
      try {
        fs.accessSync(candidate, fs.constants.X_OK);
        if (!fs.statSync(candidate).isFile()) continue;
      } catch {
        continue;
      }
      const relative = path.relative(projectRoot, fs.realpathSync(candidate));
      if (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep)) {
        throw new FlutterError('SDK_IN_HOST', 'Select an SDK installed outside the host project.');
      }
      return candidate;
    }
  }
  throw new FlutterError('SDK_NOT_FOUND', 'SDK executable not found. Check PATH or flutterBin.');
}

function launch(command, args, cwd) {
  // Flutter and Dart ship batch entry points on Windows. Only fixed arguments and
  // executable paths without cmd expansion characters may enter the command string.
  if (windows && /\.(bat|cmd)$/i.test(command)) {
    if (/[%!"\r\n]/.test(command) || args.some(arg => !/^[\w-]+$/.test(arg))) {
      throw new FlutterError('INVALID_SDK_PATH', 'Windows batch executable path contains unsupported characters.');
    }
    return spawn(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'cmd.exe'),
      ['/d', '/s', '/v:off', '/c', '""' + command + '" ' + args.join(' ') + '"'], options(true));
  }
  return spawn(command, args, options(false));

  function options(windowsVerbatimArguments) {
    return {
      cwd, windowsHide: true, windowsVerbatimArguments, detached: ownsProcessGroup,
      env: {
        ...process.env, CI: 'true', FLUTTER_SUPPRESS_ANALYTICS: 'true', DART_SUPPRESS_ANALYTICS: 'true',
        TMP: cwd, TEMP: cwd, TMPDIR: cwd,
      },
      stdio: 'pipe',
    };
  }
}

function stop(child) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  if (windows) {
    const killer = spawn(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe'),
      ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore' });
    killer.once('error', () => child.kill());
    killer.once('exit', code => { if (code) child.kill(); });
  } else if (ownsProcessGroup) {
    try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill(); }
  } else {
    child.kill('SIGKILL');
  }
}

function run(command, args, cwd, onOutput, timeoutMs) {
  return new Promise((resolve, reject) => {
    const child = launch(command, args, cwd);
    let length = 0;
    let failure;
    let result;
    const timer = setTimeout(() => fail('SDK_TIMEOUT', 'The SDK command timed out.'), timeoutMs);
    const fail = (code, message) => {
      failure ??= new FlutterError(code, message);
      stop(child);
    };
    const collect = (text, channel) => {
      if (failure || result !== undefined) return;
      length += Buffer.byteLength(text);
      if (length > limit) return fail('SDK_OUTPUT_LIMIT', 'The SDK exceeded the output limit.');
      try {
        result = onOutput(text, channel, child.stdin);
        if (result !== undefined) stop(child);
      } catch {
        fail('SDK_BAD_RESPONSE', 'The SDK returned an invalid response.');
      }
    };
    child.stdout.setEncoding('utf8').on('data', text => collect(text, 'stdout'));
    child.stderr.setEncoding('utf8').on('data', text => collect(text, 'stderr'));
    child.stdin.on('error', () => { /* The child close event provides the outcome. */ });
    child.on('error', () => fail('SDK_START_FAILED', 'Could not start the SDK command.'));
    child.on('close', code => {
      clearTimeout(timer);
      if (failure) reject(failure);
      else if (result !== undefined || code === 0) resolve(result);
      else reject(new FlutterError('SDK_COMMAND_FAILED', 'The SDK command exited unsuccessfully.'));
    });
    if (!onOutput.request) child.stdin.end();
    else child.stdin.write(onOutput.request);
  });
}

export async function capture(command, args, cwd, timeoutMs = 15_000) {
  const output = { stdout: '', stderr: '' };
  await run(command, args, cwd, (text, channel) => { output[channel] += text; }, timeoutMs);
  return output;
}

function rpc(id, method, params) {
  return JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n';
}

export async function probeMcp(command, cwd, timeoutMs = 8_000) {
  let buffer = '';
  let initialized;
  const receive = (text, channel, stdin) => {
    if (channel !== 'stdout') return;
    buffer += text;
    const lines = buffer.split('\n');
    buffer = lines.pop();
    for (const line of lines) {
      if (!line.trim()) continue;
      const { id, result } = JSON.parse(line);
      if (id === 1) {
        if (!result?.serverInfo?.name || !result.protocolVersion || !result.capabilities?.tools) throw new Error();
        initialized = result.serverInfo;
        stdin.write(rpc(undefined, 'notifications/initialized'));
        stdin.write(rpc(2, 'tools/list', {}));
      }
      if (id === 2) {
        if (!initialized || !Array.isArray(result?.tools) || !result.tools.some(tool => tool.name === 'get_runtime_errors')) {
          throw new Error();
        }
        return initialized;
      }
    }
  };
  receive.request = rpc(1, 'initialize', {
    protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'quiteer-loom', version: '1.0.0' },
  });
  const server = await run(command, ['mcp-server'], cwd, receive, timeoutMs);
  if (!server) throw new FlutterError('MCP_HANDSHAKE_FAILED', 'Dart MCP exited before listing its tools.');
  return server;
}

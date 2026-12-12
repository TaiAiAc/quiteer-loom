import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { scanDependencies, requireToolchain } from './dependencies.mjs';
import { doctor, findExecutable, npxArgs } from './doctor.mjs';

const [action, ...args] = process.argv.slice(2);

async function run() {
  if (['doctor', 'doctor-checks'].includes(action) && args.length === 0) {
    const checks = doctor();
    if (action === 'doctor-checks') {
      console.log(JSON.stringify(checks));
      return 0;
    }
    const failed = checks.some(check => check.status === 'fail');
    console.log(JSON.stringify(failed
      ? { ok: false, code: 'PLUGIN_DOCTOR_FAILED', incomplete: true, checks }
      : { ok: true, checks }));
    return failed ? 1 : 0;
  }
  if (!['scan', 'mcp', 'governed-mcp', 'bridge'].includes(action) ||
    (args.length && (args.length !== 2 || args[0] !== '--project' || !args[1]))) {
    throw Object.assign(new Error('Usage: cli.mjs doctor | scan|mcp|bridge [--project directory]'), {
      code: 'INVALID_PLUGIN_REQUEST',
    });
  }
  const projectRoot = fs.realpathSync(args[1] ?? process.cwd());
  if (action === 'scan') {
    console.log(JSON.stringify({ ok: true, result: scanDependencies(projectRoot) }));
    return 0;
  }
  if (action === 'mcp' || action === 'governed-mcp') {
    const { McpServer } = requireToolchain('@modelcontextprotocol/sdk/server/mcp.js');
    const { StdioServerTransport } = requireToolchain('@modelcontextprotocol/sdk/server/stdio.js');
    const server = new McpServer({ name: 'context7-dependencies', version: '0.4.0' });
    server.registerTool(action === 'mcp' ? 'context7_scan_dependencies' : 'scan_dependencies', { description: 'Read declared dependency names and version ranges in the selected project.' },
      () => {
        try {
          const result = scanDependencies(projectRoot);
          return { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result };
        } catch (error) {
          return { isError: true, content: [{ type: 'text', text: JSON.stringify(failure(error)) }] };
        }
      });
    if (action === 'governed-mcp') {
      const { Client } = requireToolchain('@modelcontextprotocol/sdk/client/index.js');
      const { StdioClientTransport } = requireToolchain('@modelcontextprotocol/sdk/client/stdio.js');
      const { z } = requireToolchain('zod');
      for (const [name, inputSchema] of [
        ['resolve_library_id', { query: z.string(), libraryName: z.string() }],
        ['query_docs', { query: z.string(), libraryId: z.string() }],
      ]) {
        server.registerTool(name, { inputSchema }, async (input, extra) => {
          const client = new Client({ name: 'loom-context7', version: '1' });
          const transport = new StdioClientTransport({ command: process.execPath,
            args: [process.argv[1], 'bridge', '--project', projectRoot], stderr: 'ignore' });
          try {
            await client.connect(transport, { signal: extra.signal });
            return await client.callTool({ name: name.replaceAll('_', '-'), arguments: input }, undefined, { signal: extra.signal });
          } finally { await transport.close(); }
        });
      }
    }
    await server.connect(new StdioServerTransport());
    return 0;
  }

  // Reuse the same project hash, isolation checks and settings as the plugin market.
  const { ShadowWorkspace } = await import('../../../toolchain/dist/workspace/shadow-workspace.js');
  const { LocalPluginStorage } = await import('../../../toolchain/dist/plugins/storage.js');
  const { paths } = new ShadowWorkspace(projectRoot);
  const storage = new LocalPluginStorage(paths.projectRoot, path.join(paths.rootDir, 'plugins'),
    path.join(os.homedir(), '.config', 'quiteer-loom', 'plugin-settings', paths.projectHash));
  const settings = storage.read('context7', false);
  if (!settings.enabled) throw Object.assign(new Error('Enable Context7 for this project first.'), { code: 'PLUGIN_DISABLED' });
  const checks = doctor({ config: settings.values });
  if (checks.some(check => check.status === 'fail')) {
    throw Object.assign(new Error('Context7 MCP prerequisites are missing. Run doctor.'), { code: 'PLUGIN_DOCTOR_FAILED' });
  }
  const cwd = storage.ensureCache('context7');
  const installed = findExecutable('context7-mcp');
  const executable = installed ?? findExecutable('npx');
  if (!executable) throw new Error('Context7 MCP executable is unavailable.');
  const cacheEnv = { NPM_CONFIG_CACHE: path.join(cwd, 'npm'), TMPDIR: cwd, TEMP: cwd, TMP: cwd };
  const env = Object.fromEntries(Object.entries(process.env)
    .filter(([name]) => !Object.hasOwn(cacheEnv, name.toUpperCase())));
  Object.assign(env, cacheEnv);
  const key = settings.values.CONTEXT7_API_KEY;
  if (typeof key === 'string' && key) env.CONTEXT7_API_KEY = key;
  const shim = process.platform === 'win32' && /\.(cmd|bat)$/i.test(executable);
  // Windows batch shims need cmd. Only constant command names and arguments enter it.
  const command = shim ? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'cmd.exe') : executable;
  const launchArgs = installed ? [] : npxArgs;
  const commandArgs = shim ? ['/d', '/c', installed ? 'context7-mcp' : 'npx', ...launchArgs] : launchArgs;
  return new Promise((resolve, reject) => {
    const child = spawn(command, commandArgs, {
      cwd, env, stdio: 'inherit', windowsHide: true,
    });
    child.once('error', reject);
    child.once('close', code => {
      if (code === 0) resolve(0);
      else reject(Object.assign(new Error('Context7 MCP exited unsuccessfully.'), { code: 'PLUGIN_PROCESS_EXIT' }));
    });
  });
}

function failure(error) {
  return {
    ok: false, code: error.code?.startsWith('PLUGIN_') || error.code?.startsWith('CONTEXT7_') ||
      error.code === 'INVALID_PLUGIN_REQUEST' ? error.code : 'CONTEXT7_FAILED',
    incomplete: true,
    message: error.code?.startsWith('PLUGIN_') || error.code === 'CONTEXT7_SCAN_FAILED' ||
      error.code === 'INVALID_PLUGIN_REQUEST' ? error.message : 'Context7 command failed.',
  };
}

try {
  process.exitCode = await run();
} catch (error) {
  const output = JSON.stringify(failure(error));
  if (action === 'mcp' || action === 'bridge') console.error(output);
  else console.log(output);
  process.exitCode = 1;
}

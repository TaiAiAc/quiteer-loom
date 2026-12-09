import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import { LocalPluginStorage } from '../../../toolchain/dist/plugins/storage.js';
import { ShadowWorkspace } from '../../../toolchain/dist/workspace/shadow-workspace.js';
import { configValues, devices, doctor, mcpSnippet } from './plugin.mjs';
import { FlutterError } from './sdk.mjs';
import { inspectSession } from './vm.mjs';

const id = 'flutter-dart';
const capabilities = new Set(['doctor', 'devices', 'session-status', 'runtime-errors', 'mcp-snippet']);

function workspace(projectRoot, cacheBase) {
  if (!projectRoot || !fs.statSync(projectRoot, { throwIfNoEntry: false })?.isDirectory()) {
    throw new FlutterError('INVALID_PLUGIN_REQUEST', 'Specify an existing project directory.');
  }
  const { paths } = new ShadowWorkspace(projectRoot, cacheBase);
  const storage = new LocalPluginStorage(paths.projectRoot, path.join(paths.rootDir, 'plugins'),
    path.join(os.homedir(), '.config', 'quiteer-loom', 'plugin-settings', paths.projectHash));
  return { projectRoot: paths.projectRoot, storage };
}

function writeSnapshot(cachePath, action, data) {
  const file = path.join(cachePath, action + '.json');
  const temp = file + '.' + randomUUID() + '.tmp';
  try {
    fs.writeFileSync(temp, JSON.stringify(data, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    fs.renameSync(temp, file);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

function failure(error) {
  if (typeof error?.failure === 'function') return { ok: false, ...error.failure() };
  return new FlutterError('PLUGIN_CALL_FAILED', 'Flutter debug plugin invocation failed.').failure();
}

function doctorResult(checks) {
  if (checks.some(check => check.status === 'fail')) {
    throw new FlutterError('PLUGIN_DOCTOR_FAILED', 'One or more Flutter doctor checks failed.',
      { checks });
  }
  return { status: checks.some(check => check.status === 'warn') ? 'warn' : 'pass', checks };
}

async function invoke(action, context) {
  switch (action) {
    case 'doctor': return doctorResult(await doctor(context));
    case 'devices': return devices(context);
    case 'session-status':
    case 'runtime-errors':
      return inspectSession(context.config.vmServiceUri, action === 'runtime-errors', context.config.targetDeviceId);
    case 'mcp-snippet': return mcpSnippet(context);
  }
}

async function run() {
  const { values, positionals } = parseArgs({
    options: { project: { type: 'string' } }, allowPositionals: true,
  });
  const [action] = positionals;
  if (positionals.length !== 1 || !capabilities.has(action) && action !== 'market-doctor') {
    throw new FlutterError('INVALID_PLUGIN_REQUEST',
      'Usage: node cli.mjs doctor|devices|session-status|runtime-errors|mcp-snippet [--project path]');
  }

  if (action === 'market-doctor') {
    const request = JSON.parse(fs.readFileSync(0, 'utf8'));
    const expected = process.env.QUITEER_PLUGIN_CACHE_DIR;
    if (!expected || path.resolve(expected) !== process.cwd()) {
      throw new FlutterError('PLUGIN_STORAGE_UNSAFE', 'The market must provide an external cache directory.');
    }
    const { projectRoot, storage } = workspace(request.projectRoot, path.resolve(expected, '../../..'));
    if (storage.cachePath(id) !== expected) {
      throw new FlutterError('PLUGIN_STORAGE_UNSAFE', 'Unexpected market cache directory.');
    }
    const cachePath = storage.ensureCache(id);
    const checks = await doctor({ projectRoot, cachePath, config: configValues(request.config) });
    writeSnapshot(cachePath, 'doctor', checks);
    // The market runtime owns doctor failure mapping and exit status.
    return { output: checks, exitCode: 0 };
  }

  const { projectRoot, storage } = workspace(values.project ?? process.cwd());
  const config = configValues(storage.read(id, false).values);
  const cachePath = storage.ensureCache(id);
  let output;
  try {
    output = { ok: true, result: await invoke(action, { projectRoot, cachePath, config }) };
  } catch (error) {
    output = failure(error);
  }
  writeSnapshot(cachePath, action, output);
  return { output, exitCode: output.ok ? 0 : 1 };
}

try {
  const result = await run();
  console.log(JSON.stringify(result.output));
  process.exitCode = result.exitCode;
} catch (error) {
  const invalid = error?.code?.startsWith('ERR_PARSE_ARGS');
  console.log(JSON.stringify(failure(invalid
    ? new FlutterError('INVALID_PLUGIN_REQUEST', 'Invalid Flutter debug plugin arguments.')
    : error)));
  process.exitCode = 1;
}

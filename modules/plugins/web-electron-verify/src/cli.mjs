#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { captureMcp } from './mcp.mjs';
import { capturePlaywright } from './playwright.mjs';
import { inspect } from './doctor.mjs';
import { digest, id, plainDirectory, readConfig, VerifyError, workspace } from './workspace.mjs';

const usage = 'web-electron-verify <doctor|attach-check|capture-bundle|console-errors|cache clear> ' +
  '[--project DIR] [--cdp-endpoint URL] [--url PAGE_URL] [--fresh-instance] [--json]';
const pngSignature = Buffer.from('89504e470d0a1a0a', 'hex');

function parse(argv) {
  try {
    const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: {
      project: { type: 'string', default: process.cwd() },
      'cdp-endpoint': { type: 'string' }, url: { type: 'string' }, 'fresh-instance': { type: 'boolean' },
      json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
    } });
    const command = positionals.join(' ');
    if (!values.help && !['doctor', 'attach-check', 'capture-bundle', 'console-errors', 'cache clear'].includes(command)) throw new Error();
    if (values.url !== undefined) values.url = new URL(values.url).href;
    return { command, values };
  } catch {
    throw new VerifyError('INVALID_ARGUMENTS', usage);
  }
}

const json = data => JSON.stringify(data) + '\n';

function publish(dir, cachePath, metadata, files) {
  for (const [name, contents] of Object.entries(files)) {
    if (contents !== undefined) fs.writeFileSync(path.join(dir, name), contents, { mode: 0o600, flag: 'wx' });
  }
  const artifacts = Object.keys(files).map(name => ({ name, sha256: digest(fs.readFileSync(path.join(dir, name))) }));
  const record = json({ ...metadata, artifacts });
  fs.writeFileSync(path.join(dir, 'bundle.json'), record, { mode: 0o600, flag: 'wx' });
  const bundle = path.join(cachePath, 'capture-' + digest(record));
  try {
    fs.renameSync(dir, bundle);
  } catch (error) {
    if (!['EEXIST', 'ENOTEMPTY', 'EPERM'].includes(error.code) ||
        !fs.lstatSync(bundle, { throwIfNoEntry: false })?.isDirectory() ||
        fs.readFileSync(path.join(bundle, 'bundle.json'), 'utf8') !== record ||
        !artifacts.every(({ name, sha256 }) => {
          const file = path.join(bundle, name);
          return fs.lstatSync(file, { throwIfNoEntry: false })?.isFile() && digest(fs.readFileSync(file)) === sha256;
        })) throw error;
  }
  return { bundlePath: path.join(bundle, 'bundle.json'),
    ...(Object.hasOwn(files, 'screenshot.png') && { screenshotPath: path.join(bundle, 'screenshot.png') }) };
}

export async function run(argv, dependencies = {}) {
  const { command, values } = parse(argv);
  if (values.help) return { ok: true, usage };
  let location;
  try {
    location = workspace(values.project, dependencies.env, dependencies.home);
  } catch (error) {
    if (error instanceof VerifyError) throw error;
    throw new VerifyError('INVALID_PROJECT', 'Could not resolve the project directory.');
  }
  const { cachePath, projectRoot, configPath } = location;
  if (command === 'cache clear') {
    fs.rmSync(cachePath, { recursive: true, force: true });
    return { ok: true, command, cachePath };
  }
  const config = readConfig(configPath, values['cdp-endpoint'] === undefined ? {} : { cdpEndpoint: values['cdp-endpoint'] });
  const { backend, tool, checks } = await (dependencies.inspect ?? inspect)(config, { cwd: path.dirname(fileURLToPath(import.meta.url)),
    env: dependencies.env });
  if (command === 'doctor' && checks.some(check => check.status === 'fail')) {
    throw new VerifyError('DOCTOR_FAILED', 'Verification dependencies or CDP are unavailable.', { id, checks });
  }
  if (command === 'doctor') return { ok: true, command, id, backend, checks };
  if (!backend) throw new VerifyError('BACKEND_MISSING', 'Install a capture backend using doctor.', { checks });
  if (checks.some(check => check.key === 'cdp' && check.status === 'fail')) {
    throw new VerifyError('CDP_UNAVAILABLE', 'Start a Chromium or Electron instance with CDP enabled.', { checks });
  }
  if (!config.reuseRunningInstance && !values['fresh-instance']) {
    throw new VerifyError('FRESH_INSTANCE_REQUIRED', 'Start a fresh instance and confirm it with --fresh-instance.',
      config.devCommand ? { devCommand: config.devCommand } : {});
  }

  plainDirectory(cachePath, projectRoot, true);
  const work = fs.mkdtempSync(path.join(cachePath, 'work-'));
  try {
    const output = path.join(work, 'bundle');
    fs.mkdirSync(output, { mode: 0o700 });
    const screenshotPath = path.join(output, 'screenshot.png');
    const capture = dependencies.capture ?? (backend === 'playwright-cli' ? capturePlaywright : captureMcp);
    const result = await capture(tool, { cwd: work, endpoint: config.cdpEndpoint, url: values.url, command, screenshotPath });
    if (typeof result?.url !== 'string') throw new VerifyError('INCOMPLETE_CAPTURE', 'Could not identify the page.');
    const page = new URL(result.url);
    const summary = { command, backend, page: page.protocol === 'file:' ? 'file:' : page.origin };
    if (command === 'attach-check') return { ok: true, ...summary };
    if (!Array.isArray(result.consoleLogs)) throw new VerifyError('INCOMPLETE_CAPTURE', 'Console data is missing.');
    const consoleErrors = result.consoleLogs.filter(record => ['error', 'assert'].includes(record.level));
    const metadata = { version: 1, ...summary, input: { endpoint: config.cdpEndpoint, page: summary.page,
      selectedByUrl: Boolean(values.url), pageUrlSha256: digest(result.url) }, observedSince: 'attachment',
      browser: checks.find(check => check.key === 'cdp')?.version, consoleErrorCount: consoleErrors.length };
    let files;
    if (command === 'capture-bundle') {
      if (!Array.isArray(result.networkErrors) || !result.dom || !['html', 'accessibility'].includes(result.domFormat) ||
          !fs.existsSync(screenshotPath) || !fs.readFileSync(screenshotPath).subarray(0, 8).equals(pngSignature)) {
        throw new VerifyError('INCOMPLETE_CAPTURE', 'Screenshot, network data or DOM is missing.');
      }
      metadata.domFormat = result.domFormat;
      metadata.networkErrorCount = result.networkErrors.length;
      files = { 'screenshot.png': undefined, 'console.json': json(result.consoleLogs),
        'network-errors.json': json(result.networkErrors), [result.domFormat === 'html' ? 'dom.html' : 'dom.txt']: result.dom };
    } else {
      files = { 'console-errors.json': json(consoleErrors) };
    }
    const paths = publish(output, cachePath, metadata, files);
    const resultSummary = { ...summary, ...paths, observedSince: metadata.observedSince, consoleErrorCount: consoleErrors.length,
      ...(command === 'capture-bundle' && { networkErrorCount: metadata.networkErrorCount }) };
    if (command === 'console-errors' && consoleErrors.length) {
      throw new VerifyError('CONSOLE_ERRORS', 'Console errors were observed after attaching.', resultSummary);
    }
    return { ok: true, ...resultSummary };
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

async function main(argv) {
  let result;
  try {
    result = await run(argv);
  } catch (error) {
    result = { ok: false, incomplete: true, code: error instanceof VerifyError ? error.code : 'VERIFY_FAILED',
      message: error instanceof VerifyError ? error.message : 'Verification storage or capture failed.',
      ...(error instanceof VerifyError ? error.details : {}) };
    process.exitCode = 1;
  }
  process.stdout.write(argv.includes('--json') ? json(result) : JSON.stringify(result, null, 2) + '\n');
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) await main(process.argv.slice(2));

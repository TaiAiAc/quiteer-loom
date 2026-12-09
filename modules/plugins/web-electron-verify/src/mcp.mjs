import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { setTimeout } from 'node:timers/promises';
import { VerifyError } from './workspace.mjs';

// Resolve the existing SDK from the daemon distribution in source and packaged layouts.
const require = createRequire(new URL('../../../toolchain/package.json', import.meta.url));

export async function captureMcp(tool, { endpoint, cwd, url, command, screenshotPath }) {
  let client;
  let step = 'initialize';
  try {
    const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
    const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');
    client = new Client({ name: 'web-electron-verify', version: '0.4.0' });
    const transport = new StdioClientTransport({
      command: tool.file, args: [...tool.prefix, '--browser-url=' + endpoint, '--no-usage-statistics'],
      cwd, stderr: 'ignore',
      env: { ...process.env, TMP: cwd, TEMP: cwd, TMPDIR: cwd },
    });
    await client.connect(transport, { timeout: 8000 });
    const call = async (name, args = {}) => {
      step = name;
      const result = await client.callTool({ name, arguments: args }, undefined, { timeout: 12_000 });
      if (result.isError) throw new Error(name);
      return result.content.filter(item => item.type === 'text').map(item => item.text).join('\n');
    };
    const pages = [...(await call('list_pages')).matchAll(/^\s*(\d+): (\S+)(?: \[selected\])?\s*$/gm)];
    const candidates = url ? pages.filter(page => page[2] === url) : pages;
    if (candidates.length !== 1) throw new VerifyError(candidates.length ? 'TARGET_AMBIGUOUS' : 'TARGET_MISSING',
      'Select exactly one page with --url.');
    const [, id, pageUrl] = candidates[0];
    const pageId = Number(id);
    await call('select_page', { pageId, bringToFront: false });
    if (command === 'attach-check') return { url: pageUrl };

    await setTimeout(250);
    const consoleText = await call('list_console_messages', { pageId, includePreservedMessages: true });
    const consoleLogs = parseConsole(consoleText);
    if (command === 'console-errors') return { url: pageUrl, consoleLogs };
    const networkErrors = parseNetwork(await call('list_network_requests', { pageId, includePreservedRequests: true }));
    const dom = await call('take_snapshot', { pageId });
    if (!dom) throw new Error('Empty snapshot');
    const captureFile = path.join(cwd, 'screenshot.png');
    await call('take_screenshot', { pageId, filePath: captureFile, format: 'png' });
    fs.renameSync(captureFile, screenshotPath);
    return { url: pageUrl, consoleLogs, networkErrors, dom, domFormat: 'accessibility' };
  } catch (error) {
    if (error instanceof VerifyError) throw error;
    throw new VerifyError('MCP_CAPTURE_FAILED', 'Chrome DevTools MCP could not complete ' + step + '.');
  } finally {
    await client?.close();
  }
}

export function parseConsole(output) {
  const matches = [...output.matchAll(/^msgid=\d+ \[([^\]]+)\] ([\s\S]*?)(?=^msgid=\d+ |$(?![\s\S]))/gm)];
  if (!matches.length && !/^(?:## Console messages\s*)?(?:<no console messages found>|No console messages|Showing 0(?:-| of))/i.test(output.trim())) {
    throw new Error('Unsupported console response');
  }
  return matches.map(([, level, text]) => ({ level, text: text.trimEnd() }));
}

export function parseNetwork(output) {
  const matches = [...output.matchAll(/^reqid=\d+ (\S+) (\S+) \[([^\]]+)\]/gm)];
  if (!matches.length && !/^(?:## Network requests\s*)?(?:<no requests found>|No requests|Showing 0(?:-| of))/i.test(output.trim())) {
    throw new Error('Unsupported network response');
  }
  return matches.flatMap(([, method, url, result]) => {
    const status = Number(result.match(/\b[45]\d\d\b/)?.[0]);
    if (!status && !/failed|error|net::/i.test(result)) return [];
    return [{ method, url, status: status || null, failure: status ? null : result }];
  });
}

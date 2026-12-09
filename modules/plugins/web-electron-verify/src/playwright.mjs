import fs from 'node:fs';
import path from 'node:path';
import { invoke } from './doctor.mjs';
import { VerifyError } from './workspace.mjs';

async function collect(currentPage, { url, command, screenshotPath }) {
  const pages = currentPage.context().browser().contexts().flatMap(context => context.pages());
  const candidates = url ? pages.filter(page => page.url() === url) : pages;
  if (candidates.length !== 1) return { selectionError: candidates.length ? 'TARGET_AMBIGUOUS' : 'TARGET_MISSING' };
  const [page] = candidates;
  if (command === 'attach-check') return { url: page.url() };

  const networkErrors = [];
  const onResponse = response => {
    if (response.status() >= 400) networkErrors.push({
      method: response.request().method(), url: response.url(), status: response.status(), failure: null,
    });
  };
  const onFailure = request => networkErrors.push({
    method: request.method(), url: request.url(), status: null, failure: request.failure()?.errorText ?? null,
  });
  if (command === 'capture-bundle') {
    page.on('response', onResponse);
    page.on('requestfailed', onFailure);
  }

  let dom;
  try {
    await page.waitForTimeout(250);
    if (command === 'capture-bundle') {
      dom = await page.content();
      await page.screenshot({ path: screenshotPath, timeout: 10_000 });
    }
  } finally {
    page.off('response', onResponse);
    page.off('requestfailed', onFailure);
  }

  const consoleLogs = (await page.consoleMessages()).map(message => ({
    level: message.type(), text: message.text(),
  }));
  for (const error of await page.pageErrors()) consoleLogs.push({ level: 'error', text: error.message });
  if (command === 'console-errors') return { url: page.url(), consoleLogs };
  return { url: page.url(), consoleLogs, networkErrors, dom, domFormat: 'html' };
}

export async function capturePlaywright(tool, options) {
  const { cwd, endpoint } = options;
  const args = ['-s=loom-verify', '--raw'];
  const env = { ...process.env, PWTEST_DAEMON_SESSION_DIR: cwd,
    TMP: cwd, TEMP: cwd, TMPDIR: cwd, PLAYWRIGHT_MCP_OUTPUT_DIR: cwd,
    PLAYWRIGHT_MCP_OUTPUT_MAX_SIZE: '12000000' };
  const run = (...rest) => invoke(tool, [...args, ...rest], cwd, env);
  const script = path.join(cwd, 'capture.js');
  fs.writeFileSync(script, 'async page => (' + collect + ')(page, ' + JSON.stringify(options) + ')', { mode: 0o600 });
  try {
    await run('attach', '--cdp=' + endpoint);
    const raw = await run('run-code', '--filename=' + script);
    const result = JSON.parse(raw);
    if (result.selectionError) throw new VerifyError(result.selectionError, 'Select exactly one page with --url.');
    return result;
  } catch (error) {
    if (error instanceof VerifyError) throw error;
    throw new VerifyError('PLAYWRIGHT_FAILED', 'Playwright CLI could not complete the CDP operation.');
  } finally {
    // Detach this private CLI session. Existing Chromium/Electron windows stay open.
    try { await run('detach'); } catch { /* Failure of the capture remains authoritative. */ }
  }
}

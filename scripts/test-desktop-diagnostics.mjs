// Same Playwright/Chromium setup and frontend build as test-desktop-todos.mjs.
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { preview } from 'vite';
import { ShadowToolchainDaemon } from '../modules/toolchain/dist/daemon/daemon.js';
import { IpcClient } from '../modules/toolchain/dist/ipc/client.js';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
test('desktop distinguishes verified clean, offline, failed engines and recovery over live IPC',
  { timeout: 65_000, skip: process.platform === 'win32' }, async t => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'loom-diag-ui-'));
    const project = path.join(root, 'project');
    await mkdir(project);
    await writeFile(path.join(project, 'tsconfig.json'), '{"include":["index.ts"]}');
    await writeFile(path.join(project, 'index.ts'), 'export const n: number = 1;\n');
    const missing = path.join(root, 'missing-binary');
    const start = async broken => {
      const daemon = new ShadowToolchainDaemon({
        projectRoot: project, cacheBaseDir: path.join(root, 'cache'), enableWatcher: false,
        oxlintBinary: broken ? missing : path.resolve('node_modules/oxlint/bin/oxlint'),
        ts7Binary: missing,
        vueTscBinary: broken ? missing : path.resolve('node_modules/typescript/bin/tsc'),
      });
      await daemon.start();
      return daemon;
    };
    let daemon = await start(false);
    t.after(async () => { await daemon.stop(); await rm(root, { recursive: true, force: true }); });
    const ipc = new IpcClient(daemon.workspace.paths.socketPath);
    const server = await preview({ root: 'apps/desktop', preview: { host: '127.0.0.1', port: 0 } });
    t.after(() => server.close());
    const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
    t.after(() => browser.close());
    const page = await browser.newPage();
    page.setDefaultTimeout(12_000);
    await page.goto(server.resolvedUrls.local[0], { waitUntil: 'networkidle' });
    const notices = [];
    await page.exposeFunction('nativeInvoke', async (cmd, args) => {
      const methods = { query_daemon_health: 'health', query_diagnostics: 'get_diagnostics',
        query_telemetry: 'get_telemetry', trigger_lint: 'trigger_lint', query_todos: 'list_todos' };
      if (cmd in methods) {
        assert.equal(args.projectRoot, project);
        const result = await ipc.call(methods[cmd], { caller: 'desktop' });
        return JSON.stringify({ ok: true, result });
      }
      if (cmd === 'update_tray_status') notices.push(args.statusText);
      if (cmd === 'send_desktop_notification') notices.push(args.body);
      if (cmd === 'run_project_preflight') return '{}';
      assert.ok(['run_project_preflight', 'start_daemon', 'send_desktop_notification', 'update_tray_status'].includes(cmd), cmd);
    });
    await page.evaluate(() => { window.__TAURI_INTERNALS__ = { invoke: window.nativeInvoke }; });
    await page.locator('.topbar input').fill(project);
    await page.locator('.topbar .btn-primary').click();
    await page.getByRole('button', { name: '查看诊断', exact: true }).click();
    const compact = page.locator('pre.code-box').last();
    await page.waitForFunction(() => document.querySelector('pre.code-box')?.textContent.includes('OK: 0 diagnostics'));
    await daemon.stop();
    await page.getByText('未连接', { exact: true }).waitFor();
    assert.doesNotMatch(await page.locator('section.content').innerText(), /运行中 · PID|OK: 0 diagnostics/);

    await writeFile(path.join(project, 'index.ts'), 'export const n: number = "oops";\n');
    daemon = await start(true);
    await page.getByText(/spawn .*missing-binary ENOENT/).first().waitFor();
    assert.doesNotMatch(await compact.innerText(), /OK: 0 diagnostics/);
    notices.length = 0;
    await page.getByRole('button', { name: '增量 Lint', exact: true }).click();
    await page.locator('.toast').filter({ hasText: 'Lint 未完成' }).waitFor();
    assert.doesNotMatch(notices.join('\n'), /扫描完成|错误已清零|可验收/);
    await page.locator('.sidebar').getByRole('button', { name: '总览', exact: true }).click();
    const overview = page.locator('.stat-card').filter({ hasText: '当前项目诊断' });
    assert.match(await overview.innerText(), /未完成/);
    await daemon.stop();
    daemon = await start(false);
    await page.getByRole('button', { name: '查看诊断', exact: true }).click();
    await page.locator('.topbar .btn-primary').click();
    await compact.filter({ hasText: 'TS2322' }).waitFor();
    await writeFile(path.join(project, 'index.ts'), 'export const n: number = 1;\n');
    await compact.filter({ hasText: 'OK: 0 diagnostics' }).waitFor();
  });

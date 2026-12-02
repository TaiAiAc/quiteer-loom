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
  { timeout: 85_000 }, async t => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'loom-diag-ui-'));
    const project = path.join(root, 'project');
    await mkdir(project);
    await writeFile(path.join(project, 'tsconfig.json'), '{"include":["index.ts"]}');
    await writeFile(path.join(project, 'index.ts'), 'export const n: number = 1;\n');
    const missing = path.join(root, 'missing-binary');
    const start = async broken => {
      const daemon = new ShadowToolchainDaemon({
        projectRoot: project, cacheBaseDir: path.join(root, 'cache'), enableWatcher: false,
        oxlintBinary: broken ? missing : undefined,
        ts7Binary: missing,
        vueTscBinary: broken ? missing : path.resolve('node_modules/typescript/lib/tsc.js'),
      });
      await daemon.start();
      return daemon;
    };
    let daemon = await start(false);
    t.after(async () => { await daemon.stop(); await rm(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 }); });
    const ipc = new IpcClient(daemon.workspace.paths.socketPath);
    const server = await preview({ root: 'apps/desktop', preview: { host: '127.0.0.1', port: 0 } });
    t.after(() => server.close());
    const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
    t.after(() => browser.close());
    const page = await browser.newPage();
    page.setDefaultTimeout(12_000);
    const notices = [];
    let dev = { state: 'ready', url: 'http://127.0.0.1:43210', logs: 'VITE ready on port 43210' };
    await page.exposeFunction('nativeInvoke', async (cmd, args) => {
      const methods = { query_daemon_health: 'health', query_diagnostics: 'get_diagnostics',
        query_telemetry: 'get_telemetry', trigger_lint: 'trigger_lint', query_todos: 'list_todos' };
      if (cmd in methods) {
        assert.equal(args.projectRoot, project);
        const result = await ipc.call(methods[cmd], { caller: 'desktop' });
        return JSON.stringify({ ok: true, result });
      }
      if (cmd === 'run_shadow_engine') {
        assert.equal(args.action, 'get_runtime_logs');
        return JSON.stringify({ ok: true, result: dev });
      }
      if (cmd === 'update_tray_status') notices.push(args.statusText);
      if (cmd === 'send_desktop_notification') notices.push(args.body);
      if (cmd === 'read_workspaces_registry') return JSON.stringify([{id:'qa',name:'QA',path:project,sources:[]}]);
      if (cmd === 'list_installed_skills') return '[]';
      if (cmd === 'take_main_navigation') return null;
      return '{}';
    });
    await page.addInitScript(() => { window.__TAURI_INTERNALS__ = { transformCallback: () => 1, invoke: window.nativeInvoke }; });
    await page.goto(server.resolvedUrls.local[0], { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: '查看诊断', exact: true }).click();
    const compact = page.locator('pre.code-block').last();
    await compact.filter({ hasText: 'OK: 0 diagnostics' }).waitFor().catch(async cause => { throw new Error(await compact.innerText(), { cause }); });
    const nav = label => page.getByText(label, {exact: true}).first();
    if (!await nav('构建与开发服务').isVisible()) await nav('工具链').click();
    await nav('构建与开发服务').click();
    await page.getByText('开发服务 · 正在运行 · http://127.0.0.1:43210').waitFor();
    dev = { state: 'stopped', logs: 'VITE ready on port 43210' };
    await page.getByText('开发服务 · 已停止').waitFor();
    assert.doesNotMatch(await page.locator('.page-content').innerText(), /43210/);
    await page.getByRole('button', { name: '查看日志' }).click();
    await page.locator('.engine-output').filter({hasText:'VITE ready'}).waitFor();
    await nav('项目诊断').click();
    await daemon.stop();
    await compact.filter({hasText:'未连接守护进程'}).waitFor();
    assert.doesNotMatch(await page.locator('.page-content').innerText(), /运行中 · PID|OK: 0 diagnostics/);

    await writeFile(path.join(project, 'index.ts'), 'export const n: number = "oops";\n');
    daemon = await start(true);
    await page.getByText(/spawn .*missing-binary ENOENT/).first().waitFor();
    assert.doesNotMatch(await compact.innerText(), /OK: 0 diagnostics/);
    notices.length = 0;
    await page.getByRole('button', { name: '增量 Lint', exact: true }).click();
    await compact.filter({ hasText: 'Lint 未完成' }).waitFor();
    assert.doesNotMatch(notices.join('\n'), /扫描完成|错误已清零|可验收/);
    await nav('工作台').click();
    const overview = page.locator('.diagnostics-summary');
    assert.match(await overview.innerText(), /未完成/);
    await daemon.stop();
    daemon = await start(false);
    await page.getByRole('button', { name: '查看诊断', exact: true }).click();
    await page.getByRole('button',{name:/^(同步|连接)$/}).first().click();
    await compact.filter({ hasText: 'TS2322' }).waitFor();
    await writeFile(path.join(project, 'index.ts'), 'export const n: number = 1;\n');
    await compact.filter({ hasText: 'OK: 0 diagnostics' }).waitFor();
  });

test('main-window close explains the tray before requesting a native hide', async t => {
  const server = await preview({ root: 'apps/desktop', preview: { host: '127.0.0.1', port: 0 } });
  t.after(() => server.close());
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.addInitScript(() => {
    const callbacks = [];
    const events = new Map();
    window.hideCalls = 0;
    window.mainClose = () => events.get('tray://confirm-hide')?.();
    window.__TAURI_INTERNALS__ = {
      transformCallback(fn) { callbacks.push(fn); return callbacks.length - 1; },
      async invoke(cmd, args) {
        if (cmd === 'plugin:event|listen') {
          if (args.event === 'tray://confirm-hide' && args.target.label !== 'main') throw Error('wrong target');
          events.set(args.event, callbacks[args.handler]);
          return args.handler;
        }
        if (cmd === 'hide_main_to_tray') ++window.hideCalls;
        if (cmd === 'read_workspaces_registry') return '[]';
        if (cmd === 'run_startup_self_check') return '{"ok":true,"items":[]}';
        return '{}';
      },
    };
  });
  await page.goto(server.resolvedUrls.local[0], { waitUntil: 'networkidle' });
  await page.evaluate(() => window.mainClose());
  const dialog = page.getByRole('alertdialog');
  await dialog.getByText(/打开主工作台.*退出 Quiteer Loom/).waitFor();
  await dialog.getByRole('button', { name: '留在工作台' }).click();
  assert.equal(await page.evaluate(() => window.hideCalls), 0);
  await page.evaluate(() => window.mainClose());
  await dialog.getByRole('button', { name: '收进托盘' }).click();
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(await page.evaluate(() => window.hideCalls), 1);
});

test('overview only reports startup checks returned by the native bridge', async t => {
  const server = await preview({ root: 'apps/desktop', preview: { host: '127.0.0.1', port: 0 } });
  t.after(() => server.close());
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(server.resolvedUrls.local[0], { waitUntil: 'networkidle' });
  assert.equal(await page.locator('.startup-check').count(), 0);
  await page.addInitScript(() => {
    let attempts = 0;
    window.__TAURI_INTERNALS__ = {
      transformCallback() { return 0; },
      async invoke(command) {
        if (command === 'run_startup_self_check') {
          if (++attempts === 1) throw new Error('IPC unavailable');
          return JSON.stringify({ ok: true, items: [{ id: 'cli', label: 'CLI', ok: true, detail: '就绪' }] });
        }
        if (command === 'read_workspaces_registry') return '[]';
        return '{}';
      },
    };
  });
  await page.reload();
  await page.getByRole('alert').filter({ hasText: 'IPC unavailable' }).waitFor();
  assert.equal(await page.getByText('启动自检通过', { exact: false }).count(), 0);
  await page.getByRole('button', { name: '重新自检' }).click();
  await page.getByText(/1\/1 项通过/).waitFor();
});

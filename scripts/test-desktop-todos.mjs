// Build with npm run build:ts and npm --workspace @shadow/desktop run build.
// Run with node --test scripts/test-desktop-todos.mjs and a Playwright Chromium install.
// PLAYWRIGHT_MODULE and CHROMIUM_PATH can select an existing QA installation.
import assert from 'node:assert/strict';
import { chmod, mkdtemp, mkdir, readFile, readdir, rm } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { createInterface } from 'node:readline/promises';
import { setTimeout as delay } from 'node:timers/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { preview } from 'vite';
import { ShadowToolchainDaemon } from '../modules/toolchain/dist/daemon/daemon.js';
import { IpcClient } from '../modules/toolchain/dist/ipc/client.js';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');

function gate() {
  let release;
  const promise = new Promise(resolve => { release = resolve; });
  return {
    release,
    wait: () => Promise.race([promise, delay(5000, null, { ref: false }).then(() => {
      throw new Error('Timed out waiting for a controlled IPC response');
    })]),
  };
}

// Preserve the wire envelope, including daemon errors returned over a healthy socket.
async function nativeReply(socketPath, method, params) {
  const socket = createConnection(socketPath);
  const lines = createInterface({ input: socket });
  try {
    socket.write(JSON.stringify({ id: 'desktop-test', method, params }) + '\n');
    for await (const line of lines) return line;
    throw new Error('Daemon closed without a response');
  } finally {
    lines.close();
    socket.destroy();
  }
}

test('desktop todo form and project isolation', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'loom-ui-'));
  const a = path.join(root, 'A');
  const b = path.join(root, 'B');
  const daemons = new Map();
  const start = async project => {
    const daemon = new ShadowToolchainDaemon({
      projectRoot: project, cacheBaseDir: path.join(root, 'cache'),
      enableLint: false, enableTypecheck: false, enableWatcher: false,
    });
    await daemon.start();
    daemons.set(project, daemon);
  };
  t.after(async () => {
    for (const daemon of daemons.values()) await daemon.stop();
    await rm(root, { recursive: true, force: true });
  });
  for (const project of [a, b]) {
    await mkdir(project);
    await start(project);
  }
  const items = async project => {
    const dir = daemons.get(project).workspace.paths.rootDir;
    return JSON.parse(await readFile(path.join(dir, 'todos.json'), 'utf8')).items;
  };
  const ipc = (project, method, params) =>
    new IpcClient(daemons.get(project).workspace.paths.socketPath).call(method, params);
  const server = await preview({ root: 'apps/desktop', preview: { host: '127.0.0.1', port: 0 } });
  t.after(() => server.close());
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  // Substitute only the native invoke boundary. Todo reads/writes go to actual daemon sockets.
  let afterList;
  let beforeWrite;
  async function invokeTodo(command, args) {
    const { projectRoot, attachmentsJson, ...params } = args;
    if (attachmentsJson) params.attachments = JSON.parse(attachmentsJson);
    if (command === 'query_todos') {
      const result = await ipc(projectRoot, 'list_todos', { status: 'all' });
      await afterList?.(projectRoot);
      return JSON.stringify({ ok: true, result });
    }
    const method = { create_todo: 'add_todo', edit_todo: 'update_todo', remove_todo: 'delete_todo' }[command];
    assert.ok(method, command);
    const forcedReply = await beforeWrite?.();
    if (forcedReply) return forcedReply;
    return nativeReply(daemons.get(projectRoot).workspace.paths.socketPath, method, params);
  }
  async function openTodos() {
    const page = await browser.newPage();
    page.setDefaultTimeout(5000);
    await page.goto(server.resolvedUrls.local[0], { waitUntil: 'networkidle' });
    await page.getByRole('button', { name: '工作区', exact: true }).click();
    await page.getByRole('button', { name: '待办', exact: true }).click();
    await page.exposeFunction('invokeTodo', invokeTodo);
    await page.evaluate(() => {
      window.todoListsReturned = [];
      window.__TAURI_INTERNALS__ = {
        async invoke(command, args) {
          const reply = await window.invokeTodo(command, args);
          if (command === 'query_todos') window.todoListsReturned.push(args.projectRoot);
          return reply;
        },
      };
    });
    return page;
  }
  const page = await openTodos();
  const button = name => page.getByRole('button', { name, exact: true });
  const projectInput = page.locator('.topbar input');
  const title = page.locator('.todo-modal-title-input');
  const modal = page.getByRole('dialog');
  const row = label => page.locator('.todo-row').filter({ hasText: label });
  const save = () => modal.locator('.btn-primary').click();
  await projectInput.fill(a);

  await t.test('offline and rejected saves preserve rich draft, then retry commits once', async () => {
    await button('+ 新增待办').click();
    await title.fill('A original');
    await modal.locator('[contenteditable=true]').fill('draft body');
    await modal.locator('input[type=file]').setInputFiles({
      name: 'test.png', mimeType: 'image/png',
      buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6sZsAAAAASUVORK5CYII=', 'base64'),
    });
    await modal.locator('.att-thumb img').waitFor();
    await daemons.get(a).stop();
    await save();
    await modal.getByRole('alert').waitFor();
    assert.equal(await title.inputValue(), 'A original');
    await button('存为草稿').click();
    await button('继续草稿').click();
    assert.equal(await title.inputValue(), 'A original');
    assert.equal(await modal.locator('[contenteditable=true]').innerText(), 'draft body');
    assert.equal(await modal.locator('.att-thumb img').count(), 1);

    await start(a);
    beforeWrite = () => JSON.stringify({ ok: false, error: { message: 'disk full' } });
    await save();
    await modal.getByText(/disk full/).waitFor();
    await assert.rejects(items(a), { code: 'ENOENT' });

    const started = gate();
    const release = gate();
    beforeWrite = () => { started.release(); return release.wait(); };
    await save();
    await started.wait();
    await page.keyboard.press('Control+Enter');
    release.release();
    await modal.waitFor({ state: 'hidden' });
    beforeWrite = undefined;
    await row('A original').waitFor();
    const [created] = await items(a);
    assert.equal((await items(a)).length, 1);
    assert.equal(created.id, 'T-01');
    assert.equal(created.note, 'draft body');
    assert.equal(created.attachments.length, 1);
    assert.equal(await button('继续草稿').count(), 0);
  });

  await t.test('confirmation and editor trap keyboard focus and restore it on Escape', async () => {
    const control = await ipc(a, 'add_todo', { title: 'keyboard control' });
    await button('待办').click();
    const remove = row('keyboard control').getByRole('button', { name: '删除' });
    const before = await items(a);
    await remove.click();
    const confirm = page.getByRole('alertdialog');
    const focused = locator => locator.evaluate(el => el === document.activeElement);
    assert.ok(await focused(confirm.getByRole('button', { name: '取消' })));
    for (const key of ['Shift+Tab', 'Tab', 'Tab']) {
      await page.keyboard.press(key);
      assert.ok(await confirm.evaluate(el => el.contains(document.activeElement)));
    }
    await page.keyboard.press('Escape');
    await confirm.waitFor({ state: 'hidden' });
    assert.ok(await focused(remove));
    assert.deepEqual(await items(a), before);
    await remove.click();
    await page.keyboard.press('Space'); // default action is Cancel
    await confirm.waitFor({ state: 'hidden' });
    assert.deepEqual(await items(a), before);

    const create = button('+ 新增待办');
    await create.click();
    await title.fill('keyboard draft');
    await modal.getByRole('button', { name: /创建待办/ }).focus();
    await page.keyboard.press('Tab');
    assert.ok(await modal.evaluate(el => el.contains(document.activeElement)));
    await page.keyboard.press('Escape');
    await modal.waitFor({ state: 'hidden' });
    assert.ok(await focused(create));
    await button('继续草稿').click();
    assert.equal(await title.inputValue(), 'keyboard draft');
    await button('清空草稿').click();
    await page.keyboard.press('Escape');
    assert.deepEqual(await items(a), before);
    await ipc(a, 'delete_todo', { id: control.id });
  });

  await t.test('late list, edit and delete cannot cross projects sharing an ID', async () => {
    await ipc(b, 'add_todo', { title: 'B original' });
    const started = gate();
    const release = gate();
    afterList = project => {
      if (project === b) { started.release(); return release.wait(); }
    };
    await projectInput.fill(b);
    await started.wait();
    await projectInput.fill(a);
    await row('A original').waitFor();
    release.release();
    afterList = undefined;
    await page.waitForFunction(project => window.todoListsReturned.includes(project), b);
    assert.equal(await row('B original').count(), 0);

    await projectInput.fill(b);
    await row('B original').getByRole('button', { name: '编辑' }).click();
    await title.fill('B changed');
    await daemons.get(b).stop();
    await save();
    await modal.getByRole('alert').waitFor();
    assert.equal((await items(b))[0].title, 'B original');
    assert.equal(await title.inputValue(), 'B changed');
    await start(b);
    await save();
    await row('B changed').waitFor();
    assert.equal((await items(b))[0].id, 'T-01');
    assert.equal((await items(a))[0].title, 'A original');

    await row('B changed').getByRole('button', { name: '删除' }).click();
    // Dispatch a path change while the confirmation overlay is open.
    await projectInput.evaluate((input, value) => {
      input.value = value;
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }, a);
    await button('确认删除').click();
    await row('A original').waitFor();
    assert.equal((await items(b))[0].title, 'B changed');
    assert.equal((await items(a))[0].title, 'A original');
  });
  await t.test('read-only todo storage keeps the draft and never adds a phantom row', {
    skip: process.platform === 'win32' || process.getuid?.() === 0,
  }, async () => {
    const dir = daemons.get(a).workspace.paths.rootDir;
    const file = path.join(dir, 'todos.json');
    const before = await readFile(file);
    await button('+ 新增待办').click();
    await title.fill('readonly retry');
    try {
      await chmod(dir, 0o500);
      await chmod(file, 0o400);
      await save();
      await modal.getByText(/EACCES/).waitFor();
      assert.equal(await title.inputValue(), 'readonly retry');
      assert.equal(await row('readonly retry').count(), 0);
      assert.deepEqual(await readFile(file), before);
    } finally {
      await chmod(dir, 0o700);
      await chmod(file, 0o600);
    }
    await save();
    await row('readonly retry').waitFor();
    assert.equal((await items(a)).filter(item => item.title === 'readonly retry').length, 1);
  });

  await t.test('external edit or delete is reported without overwriting data or closing the form', async () => {
    await row('A original').getByRole('button', { name: '编辑' }).click();
    await modal.locator('[contenteditable=true]').fill('unsaved local changes');
    const other = await openTodos();
    await other.locator('.topbar input').fill(a);
    await other.locator('.todo-row').filter({ hasText: 'A original' }).getByRole('button', { name: '编辑' }).click();
    await other.locator('.todo-modal-title-input').fill('external edit');
    await other.getByRole('button', { name: '保存修改', exact: true }).click();
    await other.getByRole('dialog').waitFor({ state: 'hidden' });
    await other.close();
    await save();
    await modal.getByText(/已被其他操作更新/).waitFor();
    assert.equal(await modal.locator('[contenteditable=true]').innerText(), 'unsaved local changes');
    const remote = (await items(a)).find(item => item.id === 'T-01');
    assert.equal(remote.title, 'external edit');
    assert.equal(remote.note, 'draft body');

    await ipc(a, 'delete_todo', { id: 'T-01' });
    await save();
    await modal.getByText(/already deleted/).waitFor();
    assert.equal(await modal.locator('[contenteditable=true]').innerText(), 'unsaved local changes');
    assert.ok(!(await items(a)).some(item => item.id === 'T-01'));
    await button('ESC 关闭').click();
    assert.equal(await row('external edit').count(), 0);
  });
  for (const project of [a, b]) assert.deepEqual(await readdir(project), []);
});

// Build with npm run build:ts and npm --workspace @shadow/desktop run build.
// Run with node --test scripts/test-desktop-todos.mjs and a Playwright Chromium install.
// PLAYWRIGHT_MODULE and CHROMIUM_PATH can select an existing QA installation.
import assert from 'node:assert/strict';
import { chmod, mkdtemp, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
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
  const previewFiles = new Set();
  let afterList;
  let beforeWrite;
  let afterWrite;
  async function invokeTodo(command, args) {
    const { projectRoot, attachmentsJson, keepAttachmentIdsJson, ...params } = args;
    if (keepAttachmentIdsJson) params.keepAttachmentIds = JSON.parse(keepAttachmentIdsJson);
    if (attachmentsJson) params.attachments = JSON.parse(attachmentsJson);
    if (command === 'query_todos') {
      const result = await ipc(projectRoot, 'list_todos', { status: 'all' });
      for (const todo of result.todos) {
        for (const att of todo.attachments ?? []) {
          assert.equal(path.dirname(att.path), path.join(daemons.get(projectRoot).workspace.paths.rootDir, 'assets-pool'));
          previewFiles.add(att.path);
          att.previewPath = att.path;
        }
      }
      await afterList?.(projectRoot);
      return JSON.stringify({ ok: true, result });
    }
    const method = { create_todo: 'add_todo_once', edit_todo: 'update_todo', remove_todo: 'delete_todo' }[command];
    assert.ok(method, command);
    const forcedReply = await beforeWrite?.();
    if (forcedReply) return forcedReply;
    const reply = await nativeReply(daemons.get(projectRoot).workspace.paths.socketPath, method, params);
    await afterWrite?.(JSON.parse(reply));
    return reply;
  }
  async function openTodos() {
    const page = await browser.newPage();
    page.setDefaultTimeout(5000);
    await page.goto(server.resolvedUrls.local[0], { waitUntil: 'networkidle' });
    await page.getByRole('button', { name: '工作区', exact: true }).click();
    await page.getByRole('button', { name: '待办', exact: true }).click();
    await page.exposeFunction('invokeTodo', invokeTodo);
    await page.route('**/__qa_asset__?*', async route => {
      const file = new URL(route.request().url()).searchParams.get('file');
      if (!previewFiles.has(file)) return route.abort();
      return route.fulfill({ path: file });
    });
    await page.evaluate(() => {
      window.todoListsReturned = [];
      window.todoCreatesReturned = [];
      window.__TAURI_INTERNALS__ = {
        convertFileSrc: path => '/__qa_asset__?file=' + encodeURIComponent(path),
        async invoke(command, args) {
          const reply = await window.invokeTodo(command, args);
          if (command === 'query_todos') window.todoListsReturned.push(args.projectRoot);
          if (command === 'create_todo') window.todoCreatesReturned.push(args.title);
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
  await t.test('clearing a saved body survives reload without changing status or attachment', async () => {
    const todo = await ipc(a, 'add_todo', { title: 'clear body', note: 'first\nsecond',
      contentHtml: '<p>first</p><p>second</p>', attachments: [{ name: 'saved.png', dataBase64: 'AQID' }] });
    await ipc(a, 'update_todo_status', { id: todo.id, status: 'done' });
    await button('待办').click();
    await row('clear body').getByRole('button', { name: '编辑' }).click();
    await modal.locator('[contenteditable=true]').fill('');
    await save();
    await modal.waitFor({ state: 'hidden' });
    await button('工作区配置').click();
    await button('待办').click();
    const [saved] = (await items(a)).filter(item => item.id === todo.id);
    assert.equal(saved.status, 'done');
    assert.deepEqual(saved.attachments, todo.attachments);
    assert.ok(!saved.note && !saved.contentHtml);
    await row('clear body').getByRole('button', { name: '编辑' }).click();
    assert.equal((await modal.locator('[contenteditable=true]').innerText()).trim(), '');
    await button('ESC 关闭').click();
  });

  await t.test('uploaded image reopens from cache in the list and editor after source rename and title edit', async () => {
    const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6sZsAAAAASUVORK5CYII=', 'base64');
    const source = path.join(root, '本地图.png');
    await writeFile(source, image);
    await button('+ 新增待办').click();
    await title.fill('saved file image');
    await modal.locator('input[type=file]').setInputFiles(source);
    await modal.getByRole('button', { name: '预览 本地图.png' }).waitFor();
    await button('存为草稿').click();
    await rename(source, source + '.moved');
    await button('继续草稿').click();
    await save();
    await modal.waitFor({ state: 'hidden' });
    const stored = (await items(a)).find(t => t.title === 'saved file image');
    assert.equal(stored.attachments.length, 1);

    const other = await openTodos();
    try {
      await other.locator('.topbar input').fill(a);
      const saved = other.locator('.todo-row').filter({ hasText: 'saved file image' });
      const preview = async container => {
        await container.getByRole('button', { name: '预览 本地图.png' }).click();
        const lightbox = other.getByRole('dialog', { name: '预览截图' });
        assert.equal(await lightbox.locator('img').evaluate(async img => { await img.decode(); return img.naturalWidth; }), 1);
        await lightbox.getByRole('button', { name: '关闭预览' }).click();
      };
      await preview(saved);
      await saved.getByRole('button', { name: '编辑' }).click();
      const editor = other.getByRole('dialog', { name: '编辑待办' });
      await preview(editor);
      await other.locator('.todo-modal-title-input').fill('renamed file image');
      await editor.getByRole('button', { name: '保存修改', exact: true }).click();
      await editor.waitFor({ state: 'hidden' });
      const renamed = (await items(a)).find(t => t.id === stored.id);
      assert.equal(renamed.title, 'renamed file image');
      assert.deepEqual(renamed.attachments, stored.attachments);
      assert.deepEqual(await readFile(renamed.attachments[0].path), image);
      await preview(other.locator('.todo-row').filter({ hasText: renamed.title }));
    } finally { await other.close(); }
  });

  await t.test('document-scoped clipboard images survive closing the page, with and without text', async () => {
    for (const note of ['', 'caption']) {
      const label = 'clipboard ' + (note || 'only');
      await button('+ 新增待办').click();
      await title.fill(label);
      const src = await modal.locator('[contenteditable=true]').evaluate((el, note) => {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 1;
        return new Promise(resolve => canvas.toBlob(blob => {
          const url = URL.createObjectURL(blob);
          el.focus();
          document.execCommand('insertHTML', false, '<img src="' + url + '"><p>' + note + '</p>');
          resolve(url);
        }, 'image/png'));
      }, note);
      await modal.locator('img[src^="data:image/png;base64,"]').waitFor();
      await save();
      await modal.waitFor({ state: 'hidden' });
      await page.evaluate(src => URL.revokeObjectURL(src), src);
      const persisted = (await items(a)).find(item => item.title === label);
      assert.match(persisted.contentHtml, /data:image\/png;base64,/);
      assert.doesNotMatch(persisted.contentHtml, /blob:/);
      const other = await openTodos();
      try {
        await other.locator('.topbar input').fill(a);
        const saved = other.locator('.todo-row').filter({ hasText: label });
        assert.equal(await saved.locator('img').evaluate(async img => { await img.decode(); return img.naturalWidth; }), 1);
        if (note) assert.match(await saved.innerText(), /caption/);
      } finally { await other.close(); }
    }
    await button('+ 新增待办').click();
    await title.fill('unreadable clipboard image');
    const body = modal.locator('[contenteditable=true]');
    await body.click();
    await body.evaluate(el => {
      const url = URL.createObjectURL(new Blob([], { type: 'image/png' }));
      URL.revokeObjectURL(url);
      const clipboardData = new DataTransfer();
      clipboardData.setData('text/html', '<img src="' + url + '">');
      el.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }));
    });
    await modal.getByRole('alert').filter({ hasText: '正文图片无法保存' }).waitFor();
    assert.ok(await modal.locator('.btn-primary').isDisabled());
    assert.ok(!(await items(a)).some(item => item.title === 'unreadable clipboard image'));
    await body.fill('recovered');
    await save();
    await modal.waitFor({ state: 'hidden' });
  });

  await t.test('real browser storage quota preserves the previous draft and the unsaved images', async () => {
    await button('+ 新增待办').click();
    await title.fill('saved version');
    const input = modal.locator('input[type=file]');
    const picture = { name: 'one.png', mimeType: 'image/png', buffer: Buffer.alloc(812 * 1024, 1) };
    await input.setInputFiles(picture);
    await modal.locator('.att-thumb img').first().waitFor();
    const key = 'quiteer-loom:todo-draft:' + a;
    const original = await page.evaluate(key => {
      const saved = localStorage.getItem(key);
      localStorage.setItem('quota-fixture', 'q'.repeat(3 * 1024 * 1024));
      return saved;
    }, key);
    try {
      await input.setInputFiles({ ...picture, name: 'two.png', buffer: Buffer.alloc(812 * 1024, 2) });
      await modal.locator('.att-thumb img').nth(1).waitFor();
      await title.fill('new version');
      await button('存为草稿').click();
      await modal.getByRole('alert').filter({ hasText: '本次草稿未保存' }).waitFor();
      assert.equal(await title.inputValue(), 'new version');
      assert.equal(await modal.locator('.att-thumb img').count(), 2);
      assert.equal(await page.evaluate(key => localStorage.getItem(key), key), original);
    } finally { await page.evaluate(() => localStorage.removeItem('quota-fixture')); }
    await button('存为草稿').click();
    await button('继续草稿').click();
    assert.equal(await title.inputValue(), 'new version');
    assert.equal(await modal.locator('.att-thumb img').count(), 2);
    await button('清空草稿').click();
    await button('ESC 关闭').click();
  });

  await t.test('lost create confirmation can be retried from the restored draft after daemon restart', async () => {
    await projectInput.fill(a);
    await button('+ 新增待办').click();
    await title.fill('lost acknowledgement');
    afterWrite = reply => {
      assert.equal(reply.ok, true);
      throw new Error('IPC read failed: timed out');
    };
    try {
      await save();
      await modal.getByText(/未收到创建确认/).waitFor();
      assert.equal(await title.inputValue(), 'lost acknowledgement');
    } finally {
      afterWrite = undefined;
    }
    const file = path.join(daemons.get(a).workspace.paths.rootDir, 'todos.json');
    const committed = await readFile(file);
    assert.equal(JSON.parse(committed).items.filter(t => t.title === 'lost acknowledgement').length, 1);
    await button('存为草稿').click();
    await daemons.get(a).stop();
    await start(a);
    await button('继续草稿').click();
    await save();
    await modal.waitFor({ state: 'hidden' });
    assert.deepEqual(await readFile(file), committed);
    await button('+ 新增待办').click();
    await title.fill('lost acknowledgement');
    await save();
    await modal.waitFor({ state: 'hidden' });
    assert.equal((await items(a)).filter(t => t.title === 'lost acknowledgement').length, 2);
  });

  await t.test('a delivered create reply from A leaves the active B draft and storage untouched', async () => {
    const committed = gate();
    const deliver = gate();
    const bBefore = await items(b);
    await button('+ 新增待办').click();
    await title.fill('late creation in A');
    afterWrite = reply => {
      assert.equal(reply.ok, true);
      committed.release();
      return deliver.wait();
    };
    try {
      await save();
      await committed.wait();
      await projectInput.evaluate((input, project) => {
        input.value = project;
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }, b);
      await modal.waitFor({ state: 'hidden' });
      await button('+ 新增待办').click();
      await title.fill('keep this B draft');
      deliver.release();
      await page.waitForFunction(() => window.todoCreatesReturned.includes('late creation in A'));
      assert.equal(await title.inputValue(), 'keep this B draft');
      assert.deepEqual(await items(b), bBefore);
      assert.equal((await items(a)).filter(t => t.title === 'late creation in A').length, 1);
      await button('存为草稿').click();
      await button('继续草稿').click();
      assert.equal(await title.inputValue(), 'keep this B draft');
      await button('清空草稿').click();
      await button('ESC 关闭').click();
    } finally {
      deliver.release();
      afterWrite = undefined;
      await projectInput.fill(a);
    }
  });

  await t.test('corruption appears as a read error in the list and preserves the editor on save', async () => {
    const file = path.join(daemons.get(a).workspace.paths.rootDir, 'todos.json');
    const original = await readFile(file);
    const broken = original.subarray(0, original.length >> 1);
    try {
      await writeFile(file, broken);
      await button('待办').click();
      await page.getByRole('alert').filter({ hasText: '原文件已保留' }).waitFor();
      assert.equal(await page.getByText(/当前筛选条件下暂无待办/).count(), 0);
      await button('+ 新增待办').click();
      await title.fill('unsaved draft');
      await save();
      await modal.getByRole('alert').filter({ hasText: '原文件已保留' }).waitFor();
      assert.equal(await title.inputValue(), 'unsaved draft');
      assert.deepEqual(await readFile(file), broken);
      await button('存为草稿').click();
    } finally { await writeFile(file, original); }
  });

  await t.test('both directory entries and typed project switches select the correct link storage', async () => {
    const workspacePage = await browser.newPage();
    workspacePage.setDefaultTimeout(6000);
    await workspacePage.goto(server.resolvedUrls.local[0], { waitUntil: 'networkidle' });
    let registry = '[]';
    await workspacePage.exposeFunction('workspaceInvoke', async (cmd, args = {}) => {
      const project = args.projectRoot;
      const methods = { query_daemon_health: 'health', query_diagnostics: 'get_diagnostics',
        query_telemetry: 'get_telemetry', query_todos: 'list_todos' };
      if (cmd in methods) return JSON.stringify({ ok: true, result: await ipc(project, methods[cmd], { caller: 'desktop' }) });
      if (cmd === 'write_workspaces_registry') { registry = args.jsonStr; return '{}'; }
      if (cmd === 'read_workspaces_registry') return registry;
      if (cmd === 'validate_workspace_directory') {
        assert.ok([a, b].includes(args.path));
        return JSON.stringify({ path: args.path, name: path.basename(args.path) });
      }
      if (cmd === 'save_workspace_source') return nativeReply(daemons.get(project).workspace.paths.socketPath,
        'save_source', JSON.parse(args.sourceJson));
      return '{}';
    });
    await workspacePage.evaluate(() => { window.__TAURI_INTERNALS__ = { invoke: window.workspaceInvoke }; });
    const click = name => workspacePage.getByRole('button', { name, exact: true }).click();
    await click('选择目录');
    await workspacePage.getByLabel('完整目录路径').fill(a);
    await workspacePage.getByLabel('完整目录路径').press('Enter');
    await click('工作区');
    await workspacePage.getByText('A · 外部链接 (0)').waitFor();
    await click('+ 选择目录');
    await workspacePage.getByLabel('完整目录路径').fill(a);
    await click('选择此目录');
    await click('+ 添加链接');
    await workspacePage.getByPlaceholder(/链接名称/).fill('A draft');
    const input = workspacePage.locator('.topbar input');
    await input.fill(b);
    await input.press('Enter');
    await workspacePage.getByText('B · 外部链接 (0)').waitFor();
    assert.equal(await workspacePage.getByPlaceholder(/链接名称/).count(), 0);
    assert.match(await workspacePage.locator('.task-row.active').innerText(), /当前激活/);
    await click('+ 添加链接');
    await workspacePage.getByPlaceholder(/链接名称/).fill('橙子测试');
    await workspacePage.getByPlaceholder(/完整链接/).fill('https://example.invalid/orange');
    await click('保存链接');
    await workspacePage.getByText('已保存到工作区「B」：橙子测试').waitFor();
    assert.deepEqual(await ipc(a, 'list_sources', {}).then(result => result.sources ?? result), []);
    const file = path.join(daemons.get(b).workspace.paths.rootDir, 'sources.json');
    assert.equal(JSON.parse(await readFile(file, 'utf8'))[0].label, '橙子测试');
    assert.deepEqual(JSON.parse(registry).map(ws => [ws.path, ws.sources.length]), [[b, 1], [a, 0]]);
    registry = JSON.stringify(JSON.parse(registry).map(ws => ({ ...ws, id: 'ws-legacy' })));
    await click('待办');
    await click('工作区配置');
    const bCard = workspacePage.locator('.task-row').filter({ hasText: b });
    await bCard.getByRole('button', { name: '移除' }).click();
    const confirm = workspacePage.getByRole('alertdialog');
    await confirm.getByText('移除工作区「B」？').waitFor();
    assert.ok((await confirm.innerText()).includes(b));
    await confirm.getByRole('button', { name: '取消' }).click();
    assert.equal(JSON.parse(registry).length, 2);
    await bCard.getByRole('button', { name: '移除' }).click();
    await confirm.getByRole('button', { name: '确认移除' }).click();
    await workspacePage.getByText('A · 外部链接 (0)').waitFor();
    assert.deepEqual(JSON.parse(registry).map(ws => [ws.path, ws.id]), [[a, 'ws-legacy']]);
    assert.equal(await input.inputValue(), a);
    await workspacePage.close();
  });
  for (const project of [a, b]) assert.deepEqual(await readdir(project), []);
});

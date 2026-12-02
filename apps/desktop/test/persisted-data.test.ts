import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { clearMocks, mockConvertFileSrc, mockIPC } from '@tauri-apps/api/mocks';
import { loadWorkspacesRegistry, saveWorkspacesRegistry, queryWorkspaceTodos, todoAttachmentPreview } from '../src/composables/useShadowBridge';
import { ShadowWorkspace } from '../../../modules/toolchain/src/workspace/shadow-workspace';
import { addWorkspaceTodo, editWorkspaceTodo, listWorkspaceTodos } from '../../../modules/toolchain/src/tools/todos';

test('a stored screenshot previews after reopening and survives a title edit', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-todo-preview-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  t.mock.method(os, 'homedir', () => dir);
  const project = path.join(dir, 'project');
  fs.mkdirSync(project);
  const cache = path.join(dir, 'cache');
  const image = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j8ioAAAAASUVORK5CYII=';
  const created = addWorkspaceTodo(new ShadowWorkspace(project, cache), {
    title: '截图', attachments: [{ name: 'image.png', mimeType: 'image/png', dataBase64: image }],
  });
  const reopened = new ShadowWorkspace(project, cache);
  const [todo] = listWorkspaceTodos(reopened);
  const [picture] = todo.attachments!;
  assert.equal(todo.contentHtml, undefined);
  assert.ok(!Object.hasOwn(picture, 'previewUrl'));

  Object.defineProperty(globalThis, 'window', { configurable: true, value: {} });
  t.after(() => { clearMocks(); Reflect.deleteProperty(globalThis, 'window'); });
  mockIPC(cmd => {
    assert.equal(cmd, 'query_todos');
    return JSON.stringify({ ok: true, result: { todos: [{ ...todo, attachments: [{ ...picture, previewPath: picture.path }] }] } });
  });
  mockConvertFileSrc('windows');
  assert.equal(todoAttachmentPreview(picture), undefined);
  const [displayed] = await queryWorkspaceTodos(project);
  const preview = new URL(todoAttachmentPreview(displayed.attachments![0])!);
  assert.equal(preview.hostname, 'asset.localhost');
  assert.equal(decodeURIComponent(preview.pathname.slice(1)), picture.path);
  assert.equal(fs.readFileSync(picture.path).toString('base64'), image);

  editWorkspaceTodo(reopened, { id: created.id, title: '改标题', attachments: [] });
  assert.deepEqual(listWorkspaceTodos(reopened)[0].attachments, [picture]);
  editWorkspaceTodo(reopened, { id: created.id, keepAttachmentIds: [] });
  assert.equal(listWorkspaceTodos(reopened)[0].attachments, undefined);
});

test('a failed registry read blocks replacement until a successful read, including an empty registry', async t => {
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {} });
  t.after(() => { clearMocks(); Reflect.deleteProperty(globalThis, 'window'); });
  let stored = '[{"id":"old","path":"/project","name":"旧工作区","sources":[]}]';
  let writes = 0;
  mockIPC((cmd, payload) => {
    if (cmd === 'read_workspaces_registry') return stored;
    assert.equal(cmd, 'write_workspaces_registry');
    assert.equal((payload as { before: string }).before, stored);
    writes++;
    return '[]';
  });
  assert.equal((await loadWorkspacesRegistry())[0].id, 'old');
  stored = '[{}]';
  await assert.rejects(loadWorkspacesRegistry());
  await assert.rejects(saveWorkspacesRegistry([]), /重新读取/);
  assert.equal(writes, 0);
  stored = '[]';
  assert.deepEqual(await loadWorkspacesRegistry(), []);
  assert.deepEqual(await saveWorkspacesRegistry([]), []);
  assert.equal(writes, 1);
});

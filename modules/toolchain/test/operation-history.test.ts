import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { listHistory, previewRestore, projectContext, readDocument, removeHistory, restoreHistory, saveDocument } from '../runtime/operation-history.mjs';
import { addWorkspaceTodo, deleteWorkspaceTodo, editWorkspaceTodo, listWorkspaceTodos } from '../src/tools/todos.js';
import { ShadowWorkspace } from '../src/workspace/shadow-workspace.js';
import { previewRecord, writeTrackedRecord } from '../../plugins/feishu-tables/src/record-history.mjs';
import { getTaskPacket, manageTaskVersion } from '../src/tools/task-packet.js';
import { materializeTableArchive } from '../../plugins/feishu-tables/src/materializer.mjs';
import { lookupHistory, traceOperation } from '../runtime/operation-history.mjs';

function workspace(t: TestContext) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-history-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const project = path.join(temp, 'repository'), cache = path.join(temp, 'cache');
  fs.mkdirSync(project);
  return { project, cache, ws: new ShadowWorkspace(project, cache), ctx: projectContext(project, cache) };
}
test('a failure to finalize the journal reports the committed change and its recovery ID', t => {
  const { ctx } = workspace(t);
  const rename = fs.renameSync;
  t.mock.method(fs, 'renameSync', (from: string, to: string) => {
    if (path.basename(path.dirname(to)) === 'operation-history') {
      const entry = JSON.parse(fs.readFileSync(from, 'utf8'));
      if (entry.status === 'success') throw new Error('journal write denied');
    }
    return rename(from, to);
  });
  const source = { alias: 'api', label: 'API' };
  assert.throws(() => saveDocument(ctx, 'sources', [], [source], '登记资料源'), (err: Error) => {
    const [record] = listHistory(ctx);
    assert.match(err.message, /登记资料源.*已写入.*操作日志未完成/);
    assert.ok(err.message.includes(record.id));
    assert.match(err.message, /journal write denied/);
    assert.equal(record.status, 'pending');
    return true;
  });
  assert.deepEqual(readDocument(ctx, 'sources'), [source]);
});

test('a restarted workspace can recover a deleted legacy todo without reusing IDs or touching unrelated work', t => {
  const { ctx, project, cache, ws } = workspace(t);
  fs.mkdirSync(ws.paths.rootDir, { recursive: true });
  fs.writeFileSync(path.join(ws.paths.rootDir, 'todos.json'), JSON.stringify([{ id:'T-07', title:'private note', priority:'normal',status:'pending' }]));
  deleteWorkspaceTodo(ws, 'T-07');
  const deleted = listHistory(ctx)[0];
  const reopened = new ShadowWorkspace(project, cache);
  const later = addWorkspaceTodo(reopened, { title:'next' });
  assert.equal(later.id, 'T-08');
  const preview = previewRestore(ctx, deleted.id);
  assert.equal(preview.conflicts, 0);
  assert.throws(() => restoreHistory(ctx, deleted.id, false, preview.token), /确认/);
  assert.equal(restoreHistory(ctx, deleted.id, true, preview.token).restored, true);
  assert.deepEqual(new Set(listWorkspaceTodos(reopened).map(todo => todo.id)), new Set(['T-07','T-08']));
  assert.equal(addWorkspaceTodo(reopened, { title:'third' }).id, 'T-09');
  assert.ok(listHistory(ctx).some(item => item.parent === deleted.id));
  assert.equal(JSON.stringify(listHistory(ctx)).includes('private note'), false);
  assert.throws(() => removeHistory(ctx, deleted.id, false), /确认/);
  removeHistory(ctx, deleted.id, true);
  assert.equal(listWorkspaceTodos(reopened).length, 3);
  assert.throws(() => previewRestore(ctx, deleted.id), /不存在/);
  assert.deepEqual(fs.readdirSync(project), []);
});
test('stale writes merge independent rows and reject collisions; a changed restore preview must be confirmed again', t => {
  const { ctx } = workspace(t);
  const a = { alias:'A', label:'v1' }, b = { alias:'B', label:'other' };
  saveDocument(ctx,'sources',[],[a],'add A');
  const rev = listHistory(ctx)[0].id;
  const preview = previewRestore(ctx, rev);
  saveDocument(ctx,'sources',[],[b],'add B');
  saveDocument(ctx,'sources',[a],[{ ...a,label:'v2' }],'edit A');
  assert.throws(() => saveDocument(ctx,'sources',[a],[],'delete A'), /刷新/);
  assert.throws(() => restoreHistory(ctx, rev, true, preview.token), /预览后/);
  const now = previewRestore(ctx, rev);
  const other = listHistory(ctx).find(entry => entry.action === 'edit A')!;
  assert.notEqual(now.token, previewRestore(ctx, other.id).token);
  assert.equal(now.conflicts, 1);
  restoreHistory(ctx, rev, true, now.token);
  assert.deepEqual(readDocument(ctx,'sources'), [b]);
  assert.ok(listHistory(ctx, { status:'failed' }).length);
  assert.deepEqual(listHistory(ctx, { project:ctx.project + '2' }), []);
});
test('Feishu records have private recovery data, detect subsequent edits, and restore deleted writable fields', async t => {
  const { ctx } = workspace(t);
  const url = 'https://test.feishu.cn/base/appA?table=tblA';
  let records = [{ record_id:'recA', fields:{ 标题:'原值', 计算:1 } }];
  const request = async (method: string, api: string, input?: { body: {fields: {标题: string}} }) => {
    if (api.endsWith('/fields')) return { items:[{ field_name:'标题', type:1 },{ field_name:'计算', type:2, is_computed:true }] };
    if (method === 'GET') return { items:records };
    if (method === 'PUT') Object.assign(records[0].fields, input?.body.fields);
    if (method === 'DELETE') records = [];
    if (method === 'POST') {
      records = [{ record_id:'recB', fields:{ 标题:input!.body.fields.标题, 计算:8 } }];
      return { record:records[0] };
    }
    return {};
  };
  await writeTrackedRecord(ctx,url,'update',{ id:'recA', fields:{ 标题:'改好' } },{ request });
  const updated = lookupHistory(ctx, listHistory(ctx)[0].id);
  assert.equal(updated.remote?.previous.标题, '原值');
  await previewRecord(updated,request);
  records[0].fields.标题 = '同事的修改';
  await assert.rejects(previewRecord(updated,request), /后续修改/);
  await writeTrackedRecord(ctx,url,'delete',{ id:'recA',confirm:true },{ request });
  const deleted = lookupHistory(ctx, listHistory(ctx).find(e => e.action === '删除飞书记录')!.id);
  assert.match((await previewRecord(deleted,request)).description, /新记录/);
  assert.deepEqual(deleted.remote?.previous, { 标题:'同事的修改' });
  await writeTrackedRecord(ctx,url,'create',{ fields:deleted.remote?.previous },{ request, parent:deleted.id });
  assert.equal(records[0].record_id,'recB');
  assert.equal(records[0].fields.标题,'同事的修改');
  assert.ok(!JSON.stringify(listHistory(ctx)).includes('同事的修改'));
});

test('manual removal and automatic pruning restore immutable revisions with legacy files and attachments', t => {
  const { ctx, project, cache, ws } = workspace(t);
  const legacyDir = path.join(ws.paths.rootDir, 'tasks', 'legacy');
  const taskDir = path.join(ws.paths.rootDir, 'plugins/quiteer-plugin-feishu-tables/tasks/legacy');
  fs.mkdirSync(path.join(legacyDir, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(legacyDir, 'task.md'), 'old revision');
  fs.writeFileSync(path.join(legacyDir, 'assets', 'original.png'), 'old image');
  const pull = (title: string) => materializeTableArchive({
    projectRoot: project, cacheBaseDir: cache, taskId: 'legacy', title, maxVersions: 1,
    sourceUrl: 'https://test.feishu.cn/base/book', rows: [{ title }],
    attachments: [{ filename: 'record.png', buffer: Buffer.from(title) }],
  });
  assert.equal(pull('second').version, 2);
  assert.equal(fs.existsSync(legacyDir), false);
  assert.equal(fs.existsSync(path.join(taskDir, 'task.md')), false);
  const legacy = listHistory(ctx).find(e => e.target.endsWith('r1'))!;
  const preview = previewRestore(ctx, legacy.id);
  manageTaskVersion(ws, { taskId: 'legacy', action: 'delete', version: 2 });
  assert.throws(() => restoreHistory(ctx, legacy.id, true, preview.token), /预览后/);
  restoreHistory(ctx, legacy.id, true, previewRestore(ctx, legacy.id).token);
  assert.equal(fs.readFileSync(path.join(taskDir, 'r3', 'assets', 'original.png'), 'utf8'), 'old image');
  assert.equal(getTaskPacket(ws, 'legacy')?.version, 3);
  const second = listHistory(ctx).find(e => e.action === '备份任务包旧版本' && e.target.endsWith('r2'))!;
  restoreHistory(ctx, second.id, true, previewRestore(ctx, second.id).token);
  assert.equal(fs.readFileSync(path.join(taskDir, 'r4', 'assets', 'record.png'), 'utf8'), 'second');
  assert.equal(getTaskPacket(ws, 'legacy')?.versions.find(v => v.version === 4)?.pinned, true);
  assert.equal(pull('fifth').version, 5);
  assert.equal(restoreHistory(ctx, second.id, true, previewRestore(ctx, second.id).token).restored, false);
});

test('restoring a todo edit preserves creation receipts and invalidates open editors', t => {
  const { ws, ctx } = workspace(t);
  const input = { title: 'before', creationKey: 'c'.repeat(32) };
  const created = addWorkspaceTodo(ws, input);
  const changed = editWorkspaceTodo(ws, { id: created.id, title: 'after', expectedRevision: 0 });
  const edit = listHistory(ctx).find(entry => entry.action === '编辑待办')!;
  restoreHistory(ctx, edit.id, true, previewRestore(ctx, edit.id).token);
  const retried = addWorkspaceTodo(ws, input);
  assert.equal(retried.id, created.id);
  assert.equal(retried.title, 'before');
  assert.ok(retried.revision! > changed.revision!);
  assert.throws(() => editWorkspaceTodo(ws, { id: created.id, title: 'stale', expectedRevision: changed.revision }), /已被其他操作更新/);
  assert.equal(listWorkspaceTodos(ws).length, 1);
});

test('a failed journal unlink preserves the archive and a damaged archive cannot become current', t => {
  const { ctx, project, cache, ws } = workspace(t);
  const pull = (title: string) => materializeTableArchive({ projectRoot: project, cacheBaseDir: cache, taskId: 'packet',
    title, maxVersions: 1, sourceUrl: 'https://test.feishu.cn/base/book', rows: [{ title }],
    attachments: [{ filename: 'proof.png', buffer: Buffer.from(title) }] });
  pull('first'); pull('second');
  const entry = listHistory(ctx).find(e => e.target.endsWith('r1'))!;
  const journal = path.join(cache, 'operation-history');
  const payload = path.join(ws.paths.rootDir, 'plugins/quiteer-plugin-feishu-tables/archives', entry.id, 'assets/proof.png');
  const index = path.join(ws.paths.rootDir, 'plugins/quiteer-plugin-feishu-tables/tasks/packet/index.json');
  const before = fs.readFileSync(index);
  const token = previewRestore(ctx, entry.id).token;
  const unlink = fs.unlinkSync;
  const mock = t.mock.method(fs, 'unlinkSync', (file: string) => {
    if (file === path.join(journal, entry.id + '.json')) throw new Error('unlink denied');
    unlink(file);
  });
  assert.throws(() => removeHistory(ctx, entry.id, true), /unlink denied/);
  mock.mock.restore();
  assert.equal(fs.readFileSync(payload, 'utf8'), 'first');
  assert.equal(previewRestore(ctx, entry.id).token, token);
  for (const damage of [() => fs.writeFileSync(payload, 'wrong'), () => fs.unlinkSync(payload)]) {
    damage();
    assert.throws(() => previewRestore(ctx, entry.id), /proof\.png/);
    assert.throws(() => restoreHistory(ctx, entry.id, true, token), /proof\.png/);
    assert.deepEqual(fs.readFileSync(index), before);
  }
  // Journals created before the file manifest still carry the attachment count.
  const file = path.join(journal, entry.id + '.json');
  const record = JSON.parse(fs.readFileSync(file, 'utf8'));
  delete record.archive.files;
  fs.writeFileSync(file, JSON.stringify(record));
  assert.throws(() => restoreHistory(ctx, entry.id, true), /附件数/);
  fs.writeFileSync(payload, 'first');
  assert.equal(restoreHistory(ctx, entry.id, true, previewRestore(ctx, entry.id).token).restored, true);
});

test('plugin filters retain historical operations independently of the active catalog', async t => {
  const { ctx } = workspace(t);
  await traceOperation(ctx, '创建 Git 快照', 'before-edit', () => {});
  await traceOperation(ctx, '结束进程', '4711', () => {});
  assert.deepEqual(listHistory(ctx, { pluginId: 'git-safety' }).map(row => row.target), ['before-edit']);
  assert.equal(listHistory(ctx).length, 2);
});

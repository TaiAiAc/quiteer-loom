import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  collectAttachmentsWithCache,
  materializeTableArchive,
  resolveCachedPoolAsset,
} from './materializer.mjs';

test('collectAttachmentsWithCache skips already-cached fileTokens and downloads remaining concurrently', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'feishu-materializer-test-'));
  const projectRoot = path.join(tempDir, 'project');
  const cacheBaseDir = path.join(tempDir, 'cache');
  fs.mkdirSync(projectRoot, { recursive: true });

  try {
    const firstDownloads = [];
    const firstAttachments = await collectAttachmentsWithCache(
      [
        { fileToken: 'tok_cached', filename: 'cached.png', rowRef: 1 },
        { fileToken: 'tok_cached', filename: 'cached-dup.png', rowRef: 2 },
      ],
      {
        projectRoot,
        cacheBaseDir,
        downloader: async (att) => {
          firstDownloads.push(att.fileToken);
          return Buffer.from('png-binary-1');
        },
      },
    );

    assert.deepEqual(firstDownloads, ['tok_cached']);
    assert.equal(firstAttachments.length, 2);
    assert.equal(firstAttachments[0].poolPath, firstAttachments[1].poolPath);
    assert.ok(firstAttachments.every(att => !('buffer' in att)));
    assert.equal(fs.readFileSync(firstAttachments[0].poolPath, 'utf8'), 'png-binary-1');

    const rev1 = materializeTableArchive({
      projectRoot,
      cacheBaseDir,
      taskId: 'FEISHU-TEST',
      title: '测试表',
      sourceUrl: 'https://example.feishu.cn/base/abc',
      rows: [{ 标题: 'Bug 1' }, { 标题: 'Bug 2' }],
      columns: ['标题'],
      recordKeys: ['rec1', 'rec2'],
      kind: 'bitable',
      sourceKey: 'abc',
      attachments: firstAttachments,
    });
    assert.equal(rev1.pullRev, 1);
    assert.match(rev1.versionDir.split(path.sep).join('/'), /\/plugins\/quiteer-plugin-feishu-tables\/tasks\/FEISHU-TEST\/r1$/);
    assert.ok(resolveCachedPoolAsset(projectRoot, 'tok_cached', cacheBaseDir));

    let active = 0;
    let maxActive = 0;
    const secondDownloads = [];
    const secondAttachments = await collectAttachmentsWithCache(
      [
        { fileToken: 'tok_new1', filename: 'new1.png', rowRef: 2 },
        { fileToken: 'tok_cached', filename: 'cached.png', rowRef: 1 },
        { fileToken: 'tok_new2', filename: 'new2.png', rowRef: 3 },
      ],
      {
        projectRoot,
        cacheBaseDir,
        concurrency: 3,
        downloader: async (att) => {
          active += 1;
          maxActive = Math.max(maxActive, active);
          secondDownloads.push(att.fileToken);
          await new Promise((r) => setTimeout(r, 20));
          active -= 1;
          return Buffer.from(`png-${att.fileToken}`);
        },
      },
    );

    assert.deepEqual(secondDownloads.sort(), ['tok_new1', 'tok_new2']);
    await assert.rejects(collectAttachmentsWithCache([{ fileToken: 'tok_fail', filename: 'fail.png' }], {
      projectRoot, cacheBaseDir, downloader: async () => { throw new Error('network error'); },
    }), /飞书附件拉取不完整/);
    assert.ok(maxActive >= 2, `expected concurrent downloads, got maxActive=${maxActive}`);
    assert.deepEqual(secondAttachments.map(a => a.fileToken), ['tok_new1', 'tok_cached', 'tok_new2']);
    assert.ok(secondAttachments.every(att => att.poolPath && !('buffer' in att)));

    const rev2 = materializeTableArchive({
      projectRoot,
      cacheBaseDir,
      taskId: 'FEISHU-TEST',
      title: '测试表',
      sourceUrl: 'https://example.feishu.cn/base/abc',
      rows: [{ 标题: 'Bug 1' }, { 标题: 'Bug 2' }, { 标题: 'Bug 3' }],
      columns: ['标题'],
      recordKeys: ['rec1', 'rec2', 'rec3'],
      kind: 'bitable',
      sourceKey: 'abc',
      attachments: secondAttachments,
    });
    assert.equal(rev2.pullRev, 2);
    assert.equal(rev2.assetCount, 3);
    assert.ok(fs.existsSync(path.join(rev2.versionDir, 'assets', 'cached.png')));
    assert.ok(fs.existsSync(path.join(rev2.versionDir, 'assets', 'new1.png')));
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('archive preserves repeated filenames and rejects missing pooled attachments before publication', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-feishu-archive-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const projectRoot = path.join(root, 'host');
  fs.mkdirSync(projectRoot);
  const options = { projectRoot, cacheBaseDir: path.join(root, 'cache'), taskId: 'test',
    sourceUrl: 'https://example.org/table', rows: [], kind: 'bitable', sourceKey: 'abc' };
  const attachments = Array.from({ length: 3 }, () => ({ filename: 'image.png', buffer: Buffer.from('png') }));
  const archive = materializeTableArchive({ ...options, attachments });
  const assets = path.join(archive.versionDir, 'assets');
  const files = fs.readdirSync(assets);
  assert.equal(files.length, archive.assetCount);
  assert.ok(files.every(name => fs.readFileSync(path.join(assets, name), 'utf8') === 'png'));
  const index = path.join(path.dirname(archive.versionDir), 'index.json');
  const before = fs.readFileSync(index);
  assert.throws(() => materializeTableArchive({ ...options,
    attachments: [{ filename: 'lost.png', poolPath: path.join(root, 'missing') }] }), { code: 'ENOENT' });
  assert.deepEqual(fs.readFileSync(index), before);
  assert.deepEqual(fs.readdirSync(projectRoot), []);
});

test('materializeTableArchive archives Feishu wiki/docx documents with children and delta summary', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-feishu-doc-archive-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const projectRoot = path.join(root, 'host');
  const cacheBaseDir = path.join(root, 'cache');
  fs.mkdirSync(projectRoot);
  const r1 = materializeTableArchive({
    projectRoot,
    cacheBaseDir,
    taskId: 'WIKI-DOC',
    title: 'IM 系统提示',
    sourceUrl: 'https://team.feishu.cn/wiki/nodeDoc1',
    kind: 'docx',
    sourceKey: 'docx:docObj1:nodeDoc1',
    content: '# 协议说明\n\n## 第一节\n消息结构定义。',
    children: [{ title: '子页面 A', nodeToken: 'child1', objType: 'docx', url: 'https://team.feishu.cn/wiki/child1' }],
    attachments: [{ filename: 'notice.md', buffer: Buffer.from('# attached') }],
  });
  assert.equal(r1.version, 1);
  assert.equal(r1.assetCount, 1);
  const md1 = fs.readFileSync(path.join(r1.versionDir, 'task.md'), 'utf8');
  assert.match(md1, /飞书知识库文档 \(docx\)/);
  assert.match(md1, /## 文档正文/);
  assert.match(md1, /消息结构定义/);
  assert.match(md1, /\[子页面 A\]\(https:\/\/team\.feishu\.cn\/wiki\/child1\)/);
  assert.match(fs.readFileSync(path.join(r1.versionDir, 'summary.txt'), 'utf8'), /主要章节：协议说明；第一节/);

  const r2 = materializeTableArchive({
    projectRoot,
    cacheBaseDir,
    taskId: 'WIKI-DOC',
    title: 'IM 系统提示',
    sourceUrl: 'https://team.feishu.cn/wiki/nodeDoc1',
    kind: 'docx',
    sourceKey: 'docx:docObj1:nodeDoc1',
    content: '# 协议说明\n\n## 第一节\n消息结构定义，新增字段。',
  });
  assert.equal(r2.version, 2);
  assert.match(fs.readFileSync(path.join(r2.versionDir, 'summary.txt'), 'utf8'), /较上次拉取正文变化 \+\d+ 字/);
  assert.deepEqual(fs.readdirSync(projectRoot), []);
});

// Run from the repository root after building the desktop frontend.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { preview } from 'vite';

const server = await preview({ root: 'apps/desktop', configFile: false, preview: { host: '127.0.0.1', port: 0 } });
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.QUITEER_BROWSER_PATH });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    const kinds = ['feishu-table', 'lanhu', 'api-doc', 'mastergo', 'scenario', 'custom'];
    const workspaces = ['Apple', 'Pear'].map(name => ({
      id: name, name, path: '/tmp/' + name,
      sources: kinds.map(kind => ({
        kind, label: name + ' ' + kind, alias: kind, pluginId: 'fixture',
        releaseVersion: 'v1', url: 'https://example.invalid/' + kind,
      })),
    }));
    localStorage.setItem('quiteer-loom:workspaces', JSON.stringify(workspaces));
  });
  await page.goto('http://127.0.0.1:' + server.httpServer.address().port);
  await page.getByText('资料源', { exact: true }).click();

  const categories = {
    '飞书': ['feishu-table'], '蓝湖': ['lanhu'], '接口文档': ['api-doc'], '其他': ['mastergo', 'scenario', 'custom'],
  };
  for (const [name, kinds] of Object.entries(categories)) {
    await page.getByText(name, { exact: true }).first().click();
    await page.getByText('Apple ' + kinds[0], { exact: true }).waitFor();
    assert.deepEqual(await page.locator('table strong').allTextContents(), kinds.map(kind => 'Apple ' + kind));
    assert.equal(await page.getByRole('heading', { name: '飞书账号' }).count(), Number(name === '飞书'));
    await page.getByRole('button', { name: '+ 添加链接' }).click();
    if (name !== '其他') assert.equal(await page.locator('form #source-kind').count(), 0);
    await page.getByRole('button', { name: '取消', exact: true }).click();
  }

  await page.getByText('接口文档', { exact: true }).first().click();
  await page.getByRole('button', { name: '+ 添加链接' }).click();
  await page.locator('#source-label').fill('新增接口');
  await page.locator('#source-url').fill('https://example.invalid/openapi');
  await page.getByRole('button', { name: '保存链接' }).click();
  await page.getByText('新增接口', { exact: true }).waitFor();
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('quiteer-loom:workspaces')));
  assert.equal(saved[0].sources.find(source => source.label === '新增接口').kind, 'api-doc');
  assert.equal(saved[1].sources.length, 6);

  await page.getByRole('combobox', { name: '选择工作区' }).click();
  await page.getByRole('option', { name: /Pear/ }).click();
  await page.getByText('Pear api-doc', { exact: true }).waitFor();
  assert.equal(await page.getByText('新增接口', { exact: true }).count(), 0);
  await page.getByText('接入', { exact: true }).first().click();
  await page.getByText('插件', { exact: true }).first().click();
  await page.getByRole('heading', { name: '插件', exact: true }).waitFor();
  await page.getByRole('button', { name: '刷新插件', exact: true }).click();
  await page.getByRole('heading', { name: '已发现插件 (2)' }).waitFor();
  assert.equal(await page.getByRole('heading', { name: /任务包列表/ }).count(), 0);
  assert.equal(await page.getByRole('button', { name: '管理资料源' }).count(), 0);
  await page.getByText('资料源', { exact: true }).click();
  await page.getByText('飞书', { exact: true }).first().click();
  await page.getByText('Pear feishu-table', { exact: true }).waitFor();
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await new Promise(resolve => server.httpServer.close(resolve));
}

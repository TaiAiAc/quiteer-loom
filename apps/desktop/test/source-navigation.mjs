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
  const nav = page.getByRole('navigation', { name: '工作台主导航' });

  const categories = {
    '飞书表格': ['feishu-table'], '蓝湖原型': ['lanhu'], '接口文档': ['api-doc'], '其他资料源': ['mastergo', 'scenario', 'custom'],
  };
  for (const [name, kinds] of Object.entries(categories)) {
    if (name === '接口文档' || name === '其他资料源') await nav.getByRole('button', { name: '设置' }).click();
    await page.getByRole('button', { name, exact: true }).click();
    await page.getByText('Apple ' + kinds[0], { exact: true }).waitFor();
    assert.deepEqual(await page.locator('table strong').allTextContents(), kinds.map(kind => 'Apple ' + kind));
    assert.equal(await page.getByRole('heading', { name: '飞书账号' }).count(), Number(name === '飞书表格'));
    await page.getByRole('button', { name: '+ 添加链接' }).click();
    if (name !== '其他资料源') assert.equal(await page.locator('form #source-kind').count(), 0);
    await page.getByRole('button', { name: '取消', exact: true }).click();
  }

  await page.getByRole('button', { name: '接口文档', exact: true }).click();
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
  await nav.getByRole('button', { name: '插件', exact: true }).click();
  await page.getByRole('region', { name: '插件中心' }).getByRole('heading', { name: /^插件市场/ }).waitFor();
  const hasPortRadar = await page.locator('.marketplace-card').filter({ has: page.getByRole('heading', { name: /端口雷达/ }) }).count() > 0;
  await page.getByRole('button', { name: '刷新插件', exact: true }).click();
  await page.getByRole('heading', { name: '已发现插件 (2)' }).waitFor();
  assert.equal(await page.getByRole('heading', { name: /任务包列表/ }).count(), 0);
  assert.equal(await page.getByRole('button', { name: '管理资料源' }).count(), 0);
  await nav.getByRole('button', { name: '飞书表格', exact: true }).click();
  await page.getByText('Pear feishu-table', { exact: true }).waitFor();
  await page.keyboard.press('Control+k');
  const palette = page.getByRole('dialog', { name: '命令面板' });
  const commandSearch = palette.getByRole('combobox', { name: '搜索命令' });
  await commandSearch.waitFor();
  assert.equal(await commandSearch.evaluate(element => element === document.activeElement), true);
  assert.equal(await commandSearch.getAttribute('aria-activedescendant'), null);
  await commandSearch.press('Enter');
  assert.equal(await palette.isVisible(), true);
  assert.equal(await commandSearch.getAttribute('aria-activedescendant'), null);
  await commandSearch.fill('操作记录');
  await commandSearch.press('ArrowDown');
  await commandSearch.press('Enter');
  await palette.waitFor({ state: 'hidden' });
  await page.getByRole('heading', { name: '操作记录', exact: true }).waitFor();
  await nav.getByRole('button', { name: '设置', exact: true }).click();
  await page.getByRole('button', { name: /Geist Light/ }).click();
  await page.waitForFunction(() => getComputedStyle(document.documentElement).getPropertyValue('--loom-panel').trim() === '#fff');
  await page.getByRole('button', { name: /Geist Dark/ }).click();
  await page.waitForFunction(() => getComputedStyle(document.documentElement).getPropertyValue('--loom-panel').trim() === '#0a0a0a');
  await page.getByRole('switch', { name: '全局命令快捷键' }).click();
  await page.keyboard.press('Control+k');
  assert.equal(await palette.count(), 0);
  await page.getByRole('button', { name: '搜索工作台' }).click();
  await commandSearch.waitFor();
  await page.keyboard.press('Escape');
  await palette.waitFor({ state: 'hidden' });
  assert.deepEqual(errors, []);

  const fresh = await browser.newPage();
  try {
    await fresh.goto('http://127.0.0.1:' + server.httpServer.address().port);
    const onboarding = fresh.getByRole('dialog', { name:'选择岗位预设' });
    await onboarding.getByRole('button', { name:'测试验收' }).click();
    const preview = '将为你挂载顶栏：飞书表格 · 蓝湖原型' + (hasPortRadar ? ' · 端口雷达' : '');
    await onboarding.getByText(preview, { exact: true }).waitFor();
    await onboarding.getByRole('button', { name:'先以最小工作台进入' }).click();
    await fresh.reload();
    await fresh.getByRole('button', { name:'+ 添加工作区' }).waitFor();
    assert.equal(await onboarding.count(), 0);
    await fresh.getByRole('navigation', { name:'工作台主导航' }).getByRole('button', { name:'设置', exact:true }).click();
    await fresh.getByRole('button', { name:'重新引导' }).click();
    await onboarding.waitFor();
  } finally {
    await fresh.close();
  }

  for (const [userAgent, nativeLabel, nativeAvailable] of [
    ['Mozilla/5.0 (Windows NT 10.0)', /Windows-MCP/, true],
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', /Peekaboo/, true],
    ['Mozilla/5.0 (X11; Linux x86_64)', '桌面原生操控 MCP', false],
  ]) {
    const setup = await browser.newPage({ userAgent });
    try {
      await setup.addInitScript(() => localStorage.setItem('quiteer-loom:workspaces', JSON.stringify([
        { id:'ui-fixture', name:'UI Fixture', path:'/tmp/ui-fixture', sources:[] },
      ])));
      await setup.goto('http://127.0.0.1:' + server.httpServer.address().port + '/?project=/tmp/ui-fixture');
      await setup.getByRole('button', { name: 'AI 接入', exact: true }).click();
      await setup.getByText('MCP 端点', { exact: true }).click();
      const tools = setup.getByLabel('选择 AI 工具', { exact: true });
      const switches = setup.locator('section.page-content .record-list').getByRole('switch');
      const names = () => switches.evaluateAll(items => items.map(item => item.getAttribute('aria-label')));
      await tools.getByText(/^Claude Code/).click();
      const labels = await names();
      assert.equal(labels.length, 9);
      for (const label of [/^Antigravity/, /^OpenAI Codex/, /^Cursor/, /^DeepSeek Harness/]) {
        await tools.getByText(label).click();
        assert.deepEqual(await names(), labels);
      }
      const native = setup.getByRole('switch', { name: nativeLabel });
      assert.equal(await native.isEnabled(), nativeAvailable);
      const diagnostics = setup.getByRole('switch', { name: '影子实时诊断' });
      await diagnostics.click();
      assert.equal(await diagnostics.getAttribute('aria-checked'), 'false');
      if (nativeAvailable) {
        await native.click();
        assert.equal(await native.getAttribute('aria-checked'), 'false');
      }
      assert.equal(await switches.count(), 9);
      const guidance = setup.getByRole('switch', { name: 'Modern Web Guidance' });
      await guidance.click();
      assert.equal(await setup.getByText('可选增强：安装 Modern Web Guidance Skill', { exact: true }).count(), 0);
      await setup.getByRole('button', { name: '全部开启' }).click();
      await setup.getByText((nativeAvailable ? '9' : '8') + ' / 9 已开启', { exact: true }).waitFor();
      await setup.getByText('可选增强：安装 Modern Web Guidance Skill', { exact: true }).waitFor();
    } finally {
      await setup.close();
    }
  }
} finally {
  await browser?.close();
  await new Promise(resolve => server.httpServer.close(resolve));
}

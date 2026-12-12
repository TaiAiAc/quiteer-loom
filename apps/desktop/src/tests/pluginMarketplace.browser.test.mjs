import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright-core';
import { preview } from 'vite';

const screenshotDir = process.env.QUITEER_MARKETPLACE_SCREENSHOTS;

// Run from the repository root after building the desktop frontend.
test('plugin center interactions in the built desktop frontend', { timeout: 60_000 }, async () => {
  const server = await preview({ root: 'apps/desktop', configFile: false, preview: { host: '127.0.0.1', port: 0 } });
  let browser;
  try {
    browser = await chromium.launch({ executablePath: process.env.QUITEER_BROWSER_PATH });
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, permissions: ['clipboard-read', 'clipboard-write'] });
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const capture = async name => {
      if (!screenshotDir) return;
      await page.locator('[data-vean-toast]').first().waitFor({ state: 'hidden' });
      await page.screenshot({ path: path.join(screenshotDir, name + '.png'), animations: 'disabled' });
    };
    await page.addInitScript(() => {
      localStorage.setItem('quiteer-loom:workspaces', JSON.stringify([
        { id: 'fixture', name: 'Vue 桌面项目', path: 'C:/fixtures/vue-desktop', sources: [] },
      ]));
    });
    await page.goto('http://127.0.0.1:' + server.httpServer.address().port + '/?project=C%3A%2Ffixtures%2Fvue-desktop');
    const navigation = page.getByRole('navigation', { name: '工作台主导航' });
    const plugins = navigation.getByRole('button', { name: '插件', exact: true });
    const runtime = navigation.getByRole('button', { name: '运行态', exact: true });
    const operations = page.getByRole('region', { name: '运行态' });
    const aiTab = navigation.getByRole('button', { name:'AI 接入', exact:true });
    await aiTab.click({ button:'right' });
    await page.getByRole('button', { name:'固定到最前', exact:true }).click();
    await page.reload();
    const mountedTabs = navigation.locator('.dynamic-tabs button.loom-nav-item:visible');
    assert.equal((await mountedTabs.first().innerText()).trim(), 'AI 接入');
    await aiTab.click({ button:'right' });
    await page.getByRole('button', { name:'取消固定', exact:true }).click();
    await plugins.click();

    const center = page.getByRole('region', { name: '插件中心' });
    await center.getByText('演示数据', { exact: true }).waitFor();
    await center.getByText('根据当前项目技术栈推荐').waitFor();
    await capture('marketplace');

    const card = name => center.locator('.marketplace-card').filter({ has: page.getByRole('heading', { name, exact: true }) });
    assert.deepEqual(await navigation.locator(':scope > button.loom-nav-item').allTextContents().then(labels => labels.map(l => l.trim())), ['概览', '插件', '运行态', '设置']);
    const graphify = card('Graphify');
    const lanhu = card('蓝湖原型');

    const search = center.getByRole('textbox', { name: '搜索插件', exact: true });
    await search.fill('dbhub');
    assert.equal(await center.locator('.marketplace-card').count(), 1);
    await search.fill('');
    const categories = center.getByRole('group', { name: '插件分类' });
    assert.equal(await categories.getByRole('button').count(), 5);
    const cards = center.locator('.marketplace-card');
    const catalogSize = await cards.count();
    const all = categories.getByRole('button', { name: '全部 (' + catalogSize + ')' });
    const diagnostics = categories.getByRole('button', { name: /研发诊断与工具/ });
    await diagnostics.click();
    assert.equal((await diagnostics.textContent()).trim(), '研发诊断与工具 (' + await cards.count() + ')');
    const diagnosticsCard = card('前端项目诊断');
    const diagnosticsTab = navigation.getByRole('button', { name: '代码诊断', exact: true });
    await diagnosticsCard.getByRole('switch').click();
    await diagnosticsTab.waitFor();
    await diagnosticsCard.getByRole('switch').click();
    await diagnosticsTab.waitFor({ state: 'hidden' });
    await all.click();
    const devOps = categories.getByRole('button', { name: /研发运维与安全/ });
    await devOps.click();
    assert.equal((await devOps.textContent()).trim(), '研发运维与安全 (' + await cards.count() + ')');
    await card('Sentry Observability').getByText('插件详情', { exact: true }).first().waitFor();
    await page.keyboard.press('Control+k');
    const sentrySearch = page.getByRole('dialog', { name: '命令面板' }).getByRole('combobox');
    await sentrySearch.fill('现场包');
    await page.getByRole('group', { name: /未启用插件/ }).getByRole('option', { name: /Sentry/ }).waitFor();
    await sentrySearch.press('Enter');
    await page.getByRole('region', { name: '插件详情' }).getByRole('heading', { name: 'Sentry Observability' }).waitFor();
    await page.getByRole('button', { name: /返回插件列表/ }).click();
    await all.click();
    const sentryCard = card('Sentry Observability');
    await sentryCard.getByRole('switch').click();
    for (const term of ['Sentry', 'sentry-observability']) {
      await page.keyboard.press('Control+k');
      await sentrySearch.fill(term);
      await sentrySearch.press('Enter');
      await page.getByRole('region', { name: '插件详情' }).getByRole('heading', { name: 'Sentry Observability' }).waitFor();
      await page.getByRole('button', { name: /返回插件列表/ }).click();
      assert.equal(await sentryCard.getByRole('switch').getAttribute('aria-checked'), 'true');
    }
    await page.keyboard.press('Control+k');
    await sentrySearch.fill('禁用 Sentry');
    await sentrySearch.press('Enter');
    await sentryCard.locator('[role="switch"][aria-checked="false"]').waitFor();
    await runtime.click();
    await operations.getByRole('row', { name: /Graphify/ }).first().getByText('已熔断', { exact: true }).waitFor();
    await capture('operations');
    await plugins.click();
    await center.getByRole('button', { name: '快速启用 Context7 依赖文档' }).click();
    assert.equal(await card('Context7 依赖文档').getByRole('switch').getAttribute('aria-checked'), 'true');

    await graphify.getByRole('button', { name: '环境体检', exact: true }).click();
    const details = page.getByRole('region', { name: '插件详情' });
    const secret = details.getByLabel('访问令牌', { exact: true });
    await details.getByText(/微内核已隔离/).waitFor();
    for (const name of ['重新体检', '查看运行日志', '尝试重启', '暂时禁用']) {
      await details.getByRole('button', { name, exact: true }).first().waitFor();
    }
    await secret.waitFor();
    assert.equal(await secret.inputValue(), '********');
    assert.ok((await details.boundingBox()).width > 700);
    assert.equal(await center.locator('.marketplace-card').count(), 0);
    assert.equal(await secret.getAttribute('type'), 'password');
    await capture('details');
    await details.getByRole('button', { name: /返回插件列表/ }).click();
    await details.waitFor({ state: 'hidden' });
    await graphify.getByRole('button', { name: '环境体检', exact: true }).click();
    await secret.waitFor();
    await details.getByRole('button', { name: '显示访问令牌' }).click();
    assert.equal(await secret.getAttribute('type'), 'text');
    await details.getByRole('button', { name: '隐藏访问令牌' }).click();
    assert.equal(await secret.getAttribute('type'), 'password');
    await secret.fill('another-fixture-token');
    await details.getByRole('button', { name: '立即同步配置' }).click();
    assert.equal(await secret.inputValue(), 'another-fixture-token');
    await details.getByRole('button', { name: '保存配置' }).click();
    await page.waitForFunction(() => document.querySelector('input[autocomplete="new-password"]')?.value === '********');
    await details.getByRole('button', { name: '一键清理缓存' }).click();
    const confirm = page.getByRole('alertdialog', { name: '清理 Graphify 的外部缓存？' });
    await confirm.getByRole('button', { name: '清理缓存', exact: true }).click();
    await details.getByText('0 MB', { exact: true }).waitFor();
    await confirm.waitFor({ state: 'hidden' });
    await details.getByRole('button', { name: /返回插件列表/ }).click();
    await details.waitFor({ state: 'hidden' });

    const lanhuLink = navigation.getByRole('button', { name: '蓝湖原型' });
    await lanhu.getByRole('switch').click();
    assert.equal(await lanhu.getByRole('button', { name: '进入管理页' }).isDisabled(), true);
    assert.equal(await lanhuLink.count(), 0);
    await lanhu.getByRole('switch').click();
    await lanhuLink.waitFor();
    await lanhu.getByRole('button', { name: '进入管理页' }).click();
    await page.getByRole('heading', { name: '蓝湖原型', exact: true }).waitFor();

    await runtime.click();
    const row = operations.getByRole('row', { name: /Graphify/ }).first();
    await row.getByText('已熔断', { exact: true }).waitFor();
    await row.getByRole('button', { name: '解除熔断' }).click();
    await row.getByText('空闲', { exact: true }).waitFor();
    await row.getByRole('button', { name: '重启', exact: true }).waitFor();
    await row.getByRole('button', { name: 'Graphify 日志' }).click();
    const logs = page.getByRole('dialog', { name: 'Graphify · 运行日志' });
    await logs.getByText('熔断已解除，等待下一次调用。', { exact: true }).waitFor();
    await capture('logs');
    await page.keyboard.press('Escape');
    await logs.waitFor({ state: 'hidden' });
    await plugins.click();
    const presets = center.getByRole('region', { name: '岗位快捷预设' });
    await presets.getByRole('button', { name: '通用办公 / 产品' }).click();
    await presets.getByRole('button', { name: '覆盖' }).click();
    await navigation.getByRole('button', { name: '概览', exact: true }).click();
    await page.getByRole('heading', { name: '飞书表格', exact: true }).waitFor();
    await page.getByLabel('工作区指标').getByText('2 / ' + catalogSize, { exact: true }).waitFor();
    assert.equal(await page.getByRole('button', { name:'驾驶舱', exact:true }).count(), 0);
    await page.keyboard.press('Control+k');
    const palette = page.getByRole('dialog', { name:'命令面板' });
    assert.equal(await palette.getByRole('group', { name:/未启用插件/ }).count(), 0);
    const searchCommands = palette.getByRole('combobox');
    await searchCommands.fill('现场包');
    await palette.getByRole('group', { name:/未启用插件/ }).waitFor();
    await searchCommands.press('Enter');
    await page.getByRole('heading', { name:'Sentry Observability', exact:true }).waitFor();
    await page.getByRole('button', { name:/返回插件列表/ }).click();
    await diagnosticsCard.getByRole('switch').click();
    await navigation.getByRole('button', { name:'概览', exact:true }).click();
    await page.getByRole('heading', { name:'代码诊断', exact:true }).waitFor();
    await page.getByRole('button', { name:'驾驶舱', exact:true }).waitFor();
    await page.setViewportSize({ width: 320, height: 900 });
    await navigation.getByRole('button', { name:/更多/ }).click();
    const overflow = page.getByRole('button', { name:'蓝湖原型', exact:true });
    await overflow.click();
    await navigation.locator('[aria-current="page"]').filter({ hasText:'蓝湖原型' }).waitFor();
    await page.keyboard.press('Escape');
    await page.keyboard.press('Control+k');
    await searchCommands.fill('禁用 蓝湖原型');
    await searchCommands.press('Enter');
    await navigation.getByRole('button', { name:'概览', exact:true }).and(navigation.locator('[aria-current="page"]')).waitFor();
    await page.setViewportSize({ width: 1440, height: 1000 });
    await plugins.click();
    await presets.getByRole('button', { name:'前端开发' }).click();
    await presets.getByRole('button', { name:'覆盖' }).click();
    await page.waitForFunction(() => document.querySelector('[aria-label="岗位快捷预设"] [aria-pressed="true"]')?.textContent.trim() === '前端开发');
    for (const name of ['代码诊断', 'AI 接入', '蓝湖原型', '端口雷达']) {
      await navigation.getByRole('button', { name, exact: true }).waitFor();
    }
    assert.equal(await card('Sentry Observability').getByRole('switch').getAttribute('aria-checked'), 'true');
    await navigation.getByRole('button', { name:'概览', exact:true }).click();
    await page.getByRole('heading', { name:'代码诊断', exact:true }).waitFor();
    await page.getByRole('heading', { name: 'Git 安全', exact: true }).waitFor();
    await page.getByLabel('工作区指标').getByText('7 / ' + catalogSize, { exact: true }).waitFor();
    assert.equal(await page.getByRole('button', { name: '创建快照', exact: true }).isDisabled(), true);
    const settings = navigation.getByRole('button', { name: '设置', exact: true });
    await settings.click();
    const guide = page.getByRole('dialog', { name: '选择岗位预设' });
    for (const close of ['escape', 'backdrop', 'cancel-minimal']) {
      await page.getByRole('button', { name: '重新引导' }).click();
      await guide.waitFor();
      if (close === 'escape') await page.keyboard.press('Escape');
      if (close === 'backdrop') await page.mouse.click(2, 2);
      if (close === 'cancel-minimal') {
        await guide.getByRole('button', { name: '先以最小工作台进入' }).click();
        await page.getByRole('alertdialog').getByRole('button', { name: '取消' }).click();
      }
      await guide.waitFor({ state: 'hidden' });
      await diagnosticsTab.waitFor();
      await plugins.click();
      assert.equal(await sentryCard.getByRole('switch').getAttribute('aria-checked'), 'true');
      await settings.click();
    }
    for (const action of ['取消', 'Escape', '仅追加', '覆盖']) {
      await page.getByRole('button', { name: '重新引导' }).click();
      await guide.getByRole('button', { name: '进入工作区' }).click();
      const confirmation = guide.getByRole('group', { name: '确认应用岗位预设' });
      await confirmation.getByText(/覆盖将关闭.*Sentry Observability/).waitFor();
      if (action === 'Escape') await page.keyboard.press('Escape');
      else await confirmation.getByRole('button', { name: action, exact: true }).click();
      if (action === '取消') await guide.getByRole('button', { name: '进入工作区' }).waitFor();
      if (await guide.isVisible()) await page.keyboard.press('Escape');
      await guide.waitFor({ state: 'hidden' });
      await navigation.getByRole('button', { name: '概览', exact: true }).click();
      const count = action === '覆盖' ? 2 : action === '仅追加' ? 8 : 7;
      await page.getByLabel('工作区指标').getByText(count + ' / ' + catalogSize, { exact: true }).waitFor();
      await settings.click();
    }
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    await new Promise(resolve => server.httpServer.close(resolve));
  }
});

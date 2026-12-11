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
    await plugins.click();

    const center = page.getByRole('region', { name: '插件中心' });
    await center.getByText('演示数据', { exact: true }).waitFor();
    await center.getByText('根据当前项目技术栈推荐').waitFor();
    await capture('marketplace');

    const card = name => center.locator('.marketplace-card').filter({ has: page.getByRole('heading', { name, exact: true }) });
    const shellcheck = card('ShellCheck');
    const graphify = card('Graphify 代码图谱');
    const lanhu = card('蓝湖设计稿');

    const search = center.getByRole('textbox', { name: '搜索插件', exact: true });
    await search.fill('shellcheck');
    await shellcheck.getByRole('button', { name: '复制命令' }).click();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'winget install --id koalaman.shellcheck --exact');
    assert.equal(await shellcheck.getByRole('button', { name: '配置' }).count(), 0);
    assert.equal(await center.locator('.marketplace-card').count(), 1);
    await search.fill('');
    const categories = center.getByRole('tablist', { name: '插件分类' });
    await categories.getByText('研发诊断与工具', { exact: true }).click();
    await card('DBHub 数据库').getByRole('button', { name: '环境体检' }).waitFor();
    assert.equal(await card('AI 接入').count(), 0);
    const frontendDiagnostics = card('前端项目诊断');
    const diagnosticsTab = navigation.getByRole('button', { name: '项目诊断', exact: true });
    await diagnosticsTab.waitFor();
    await frontendDiagnostics.getByRole('switch').click();
    await diagnosticsTab.waitFor({ state: 'hidden' });
    await navigation.getByRole('button', { name: '概览', exact: true }).click();
    const metrics = page.locator('[aria-label="工作区指标"]');
    await metrics.getByText('安全快照', { exact: true }).waitFor();
    assert.equal(await metrics.getByText('类型检查', { exact: true }).count(), 0);
    assert.equal(await metrics.getByText('Oxlint', { exact: true }).count(), 0);
    await plugins.click();
    await categories.getByText('研发诊断与工具', { exact: true }).click();
    await frontendDiagnostics.getByRole('switch').click();
    await diagnosticsTab.waitFor();
    await navigation.getByRole('button', { name: '概览', exact: true }).click();
    await metrics.getByText('类型检查', { exact: true }).waitFor();
    await metrics.getByText('Oxlint', { exact: true }).waitFor();
    await plugins.click();
    await categories.getByText('AI 接入与知识', { exact: true }).click();
    const harness = card('AI 接入');
    await harness.getByRole('button', { name: '配置', exact: true }).waitFor();
    const harnessTab = navigation.getByRole('button', { name: 'AI 接入', exact: true });
    await harnessTab.waitFor();
    await harness.getByRole('switch').click();
    await harnessTab.waitFor({ state: 'hidden' });
    await harness.getByRole('switch').click();
    await harnessTab.waitFor();
    await categories.getByText('全部', { exact: true }).click();
    await runtime.click();
    await operations.getByRole('row', { name: /Graphify 代码图谱/ }).first().getByText('已熔断', { exact: true }).waitFor();
    await capture('operations');
    await plugins.click();
    await center.getByRole('button', { name: '快速启用 Vue 语言工具' }).click();
    assert.equal(await card('Vue 语言工具').getByRole('switch').getAttribute('aria-checked'), 'true');

    await graphify.getByRole('button', { name: '环境体检', exact: true }).click();
    const details = page.getByRole('region', { name: '插件详情' });
    const secret = details.getByLabel('访问令牌', { exact: true });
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
    const confirm = page.getByRole('alertdialog', { name: '清理 Graphify 代码图谱 的外部缓存？' });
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
    const row = operations.getByRole('row', { name: /Graphify 代码图谱/ }).first();
    await row.getByText('已熔断', { exact: true }).waitFor();
    await row.getByRole('button', { name: '解除熔断' }).click();
    await row.getByText('空闲', { exact: true }).waitFor();
    await row.getByRole('button', { name: '重启', exact: true }).waitFor();
    await row.getByRole('button', { name: 'Graphify 代码图谱 日志' }).click();
    const logs = page.getByRole('dialog', { name: 'Graphify 代码图谱 · 运行日志' });
    await logs.getByText('熔断已解除，等待下一次调用。', { exact: true }).waitFor();
    await capture('logs');
    await page.keyboard.press('Escape');
    await logs.waitFor({ state: 'hidden' });
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    await new Promise(resolve => server.httpServer.close(resolve));
  }
});

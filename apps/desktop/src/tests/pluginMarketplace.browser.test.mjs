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
    await page.getByText('接入', { exact: true }).first().click();
    await page.getByText('插件', { exact: true }).first().click();

    const center = page.getByRole('region', { name: '插件中心' });
    await center.getByText('演示数据', { exact: true }).waitFor();
    await center.getByText('根据当前项目技术栈推荐').waitFor();
    await capture('marketplace');

    const card = name => center.locator('.marketplace-card').filter({ has: page.getByRole('heading', { name, exact: true }) });
    const shellcheck = card('ShellCheck');
    const graphify = card('Graphify 代码图谱');
    const lanhu = card('蓝湖设计稿');

    const search = center.getByRole('textbox', { name: '搜索插件', exact: true });
    const categories = center.getByRole('group', { name: '插件分类' });
    assert.equal(await categories.getByRole('button', { name: /安全与运维/ }).count(), 0);
    assert.equal(await categories.getByRole('button', { name: /诊断与运维/ }).count(), 1);
    assert.equal(await card('Context7').getByText('零配置 · 开启即自动接入').count(), 1);
    await search.fill('shellcheck');
    await shellcheck.getByRole('button', { name: '复制命令' }).click();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'winget install --id koalaman.shellcheck --exact');
    assert.equal(await shellcheck.getByRole('button', { name: '配置与详情' }).count(), 0);
    assert.equal(await center.locator('.marketplace-card').count(), 1);
    await search.fill('');
    await categories.getByRole('button', { name: /数据库/ }).click();
    assert.equal(await center.locator('.marketplace-card').count(), 1);
    await card('DBHub 数据库').getByRole('button', { name: '配置与详情' }).click();
    const databaseDrawer = page.getByRole('dialog', { name: /DBHub 数据库/ });
    await databaseDrawer.getByText('配置只读连接后重新体检。').waitFor();
    const databaseType = databaseDrawer.getByRole('combobox', { name: '数据库类型' });
    assert.deepEqual(await databaseType.locator('option').evaluateAll(options => options.slice(1).map(option => option.value)),
      ['postgres', 'mysql', 'sqlite', 'sqlserver']);
    assert.equal(await databaseDrawer.getByRole('switch', { name: '只读模式' }).getAttribute('aria-checked'), 'true');
    const saveDatabase = databaseDrawer.getByRole('button', { name: '保存配置' });
    const command = databaseDrawer.getByText(/^npm --prefix /);
    const copyCommand = databaseDrawer.getByRole('button', { name: '复制命令' });
    const drawerContent = databaseDrawer.locator('.marketplace-drawer-content');
    await databaseDrawer.getByRole('button', { name: '重新体检' }).waitFor();
    await page.waitForFunction(() => !document.getAnimations().some(animation => animation.playState === 'running'
      && animation.effect?.target?.matches('.marketplace-drawer')));
    assert.equal(Math.round((await databaseDrawer.boundingBox()).width), 520);
    assert.equal(await drawerContent.evaluate(el => el.scrollWidth - el.clientWidth), 0, 'drawer content overflows horizontally');
    const { x, width } = await drawerContent.boundingBox();
    for (const control of [
      databaseDrawer.getByRole('button', { name: '重新体检' }),
      saveDatabase,
      databaseDrawer.getByRole('button', { name: '显示只读连接字符串' }),
      databaseDrawer.getByRole('switch', { name: '只读模式' }),
      copyCommand,
      databaseDrawer.getByRole('button', { name: '复制路径' }),
    ]) {
      const bounds = await control.boundingBox();
      assert.ok(bounds && bounds.x >= x && bounds.x + bounds.width <= x + width + 1,
        `drawer control outside the content bounds: ${await control.getAttribute('aria-label') ?? await control.textContent()}`);
    }
    await copyCommand.click();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), await command.textContent());
    assert.equal(await saveDatabase.isDisabled(), true);
    await databaseType.selectOption('sqlite');
    assert.equal(await saveDatabase.isEnabled(), true);
    await capture('drawer-overflow');
    await page.keyboard.press('Escape');
    await databaseDrawer.waitFor({ state: 'hidden' });
    await categories.getByRole('button', { name: /全部/ }).click();
    await center.getByText('运转总控台', { exact: true }).click();
    await center.getByRole('row', { name: /Graphify 代码图谱/ }).first().getByText('已熔断', { exact: true }).waitFor();
    assert.deepEqual(await center.getByRole('table', { name: '插件运行状态' }).locator('tbody [data-status]').evaluateAll(
      badges => badges.map(badge => badge.dataset.status),
    ), ['circuit-open', 'degraded', 'running', 'running', 'idle', 'disabled', 'disabled', 'disabled']);
    await center.getByText('核心内核隔离保护中', { exact: true }).waitFor();
    await center.getByText('单插件异常自动熔断，不影响主程序与其他插件', { exact: true }).waitFor();
    assert.equal(await center.getByText('最近调用', { exact: true }).count(), 0);
    await center.getByRole('heading', { name: '最近 AI 工具调用流' }).waitFor();
    await capture('operations');
    await center.getByText('插件市场', { exact: true }).click();
    await center.getByRole('button', { name: '快速启用 Vue 语言工具' }).click();
    assert.equal(await card('Vue 语言工具').getByRole('switch').getAttribute('aria-checked'), 'true');

    await graphify.getByRole('button', { name: '环境体检', exact: true }).click();
    const drawer = page.getByRole('dialog', { name: /Graphify 代码图谱/ });
    const secret = drawer.getByLabel('访问令牌', { exact: true });
    await secret.waitFor();
    assert.equal(await drawer.getByRole('button', { name: '重新体检' }).isEnabled(), true);
    assert.equal(await secret.inputValue(), '********');
    assert.equal(Math.round((await drawer.boundingBox()).width), 520);
    assert.equal(await secret.getAttribute('type'), 'password');
    await capture('drawer');
    await page.keyboard.press('Escape');
    await drawer.waitFor({ state: 'hidden' });
    await graphify.getByRole('button', { name: '环境体检', exact: true }).click();
    await secret.waitFor();
    await drawer.getByRole('button', { name: '显示访问令牌' }).click();
    assert.equal(await secret.getAttribute('type'), 'text');
    await drawer.getByRole('button', { name: '隐藏访问令牌' }).click();
    assert.equal(await secret.getAttribute('type'), 'password');
    await secret.fill('another-fixture-token');
    await drawer.getByRole('button', { name: '立即同步配置' }).click();
    assert.equal(await secret.inputValue(), 'another-fixture-token');
    await drawer.getByRole('button', { name: '保存配置' }).click();
    await page.waitForFunction(() => document.querySelector('input[autocomplete="new-password"]')?.value === '********');
    await drawer.getByRole('button', { name: '一键清理缓存' }).click();
    const confirm = page.getByRole('alertdialog', { name: '清理 Graphify 代码图谱 的外部缓存？' });
    await confirm.getByRole('button', { name: '清理缓存', exact: true }).click();
    await drawer.getByText('0 MB', { exact: true }).waitFor();
    await confirm.waitFor({ state: 'hidden' });
    await drawer.getByRole('button', { name: '关闭插件详情' }).click();
    await drawer.waitFor({ state: 'hidden' });

    const sources = page.getByText('资料源', { exact: true }).first();
    const lanhuLink = page.getByText('蓝湖', { exact: true }).first();
    await lanhu.getByRole('switch').click();
    assert.equal(await lanhu.getByRole('button', { name: '进入管理页' }).isDisabled(), true);
    await sources.click();
    assert.equal(await lanhuLink.count(), 0);
    await lanhu.getByRole('switch').click();
    await lanhuLink.waitFor();
    await lanhu.getByRole('button', { name: '进入管理页' }).click();
    await page.getByRole('heading', { name: '蓝湖', exact: true }).waitFor();

    await page.getByText('接入', { exact: true }).first().click();
    await page.getByText('插件', { exact: true }).first().click();
    await center.getByText('运转总控台', { exact: true }).click();
    const row = center.getByRole('row', { name: /Graphify 代码图谱/ }).first();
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

    const themeSwitch = page.getByRole('switch', { name: '切换夜间模式' });
    const lightStatusColor = await row.getByText('空闲', { exact: true }).evaluate(el => getComputedStyle(el).backgroundColor);
    await themeSwitch.click();
    await page.waitForFunction(() => getComputedStyle(document.documentElement).colorScheme === 'dark');
    assert.notEqual(await row.getByText('空闲', { exact: true }).evaluate(el => getComputedStyle(el).backgroundColor), lightStatusColor);
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    await new Promise(resolve => server.httpServer.close(resolve));
  }
});

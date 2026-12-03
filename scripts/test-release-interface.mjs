// Run against built desktop and VitePress outputs with the same Playwright setup as test-desktop-todos.
import test from 'node:test';
import assert from 'node:assert/strict';
import { preview } from 'vite';
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');

async function open(t, root, outDir, options = {}) {
  const server = await preview({root, build: {outDir}, preview: {host: '127.0.0.1', port: 0}});
  t.after(() => server.close());
  const browser = await chromium.launch({executablePath: process.env.CHROMIUM_PATH});
  t.after(() => browser.close());
  const page = await browser.newPage(options);
  page.setDefaultTimeout(7000);
  return {page, url: server.resolvedUrls.local[0]};
}

async function contrast(locator) {
  return locator.evaluate(el => {
    const ctx = document.createElement('canvas').getContext('2d');
    ctx.fillStyle = 'white'; ctx.fillRect(0, 0, 1, 1);
    const parents = [];
    for (let n = el; n; n = n.parentElement) parents.unshift(n);
    for (const n of parents) { ctx.fillStyle = getComputedStyle(n).backgroundColor; ctx.fillRect(0, 0, 1, 1); }
    function luminance() {
      const rgb = [...ctx.getImageData(0, 0, 1, 1).data].slice(0,3).map(x => x / 255)
        .map(x => x <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4);
      return .2126 * rgb[0] + .7152 * rgb[1] + .0722 * rgb[2];
    }
    const bg = luminance();
    ctx.fillStyle = getComputedStyle(el).color; ctx.fillRect(0, 0, 1, 1);
    const fg = luminance();
    return (Math.max(bg, fg) + .05) / (Math.min(bg, fg) + .05);
  });
}
test('saved todos and recovered rich drafts remain readable across themes and Escape in the editor saves the draft', async t => {
  const {page,url} = await open(t, 'apps/desktop', 'dist', {viewport:{width:1180,height:760}});
  await page.addInitScript(() => {
    const project = '/tmp/loom-editor-fixture';
    let navigation = ['todos', project];
    window.__TAURI_INTERNALS__ = {
      transformCallback: () => 1,
      async invoke(command) {
        if (command === 'take_main_navigation') { const value = navigation; navigation = null; return value; }
        if (command === 'read_workspaces_registry') return JSON.stringify([{id:'ws', name:'测试项目',path:project,folders:[project],sources:[]}]);
        if (command === 'query_todos') return JSON.stringify({ok:true,result:{todos:[
          {id:'T-01',title:'已保存标题',note:'已保存正文',contentHtml:'<p>已保存正文</p>',priority:'normal',status:'pending',createdAt:'2026-12-01T10:00:00Z'}
        ]}});
        if (command === 'list_installed_skills') return '[]';
        return '{}';
      },
    };
  });
  await page.goto(url);
  const button = name => page.getByRole('button', {name, exact:true});
  await button('+ 新增待办').click();
  const dialog = page.getByRole('dialog');
  const title = dialog.locator('#todo-title');
  const body = dialog.locator('[contenteditable=true]');
  await title.fill('草稿标题'); await body.fill('草稿正文');
  await body.press('Escape');
  await dialog.waitFor({state:'hidden'});
  const toggle = page.getByRole('switch',{name:'切换夜间模式'});
  for (const dark of [true,false]) {
    if ((await toggle.getAttribute('aria-checked') === 'true') !== dark) await toggle.click();
    for (const [opener, content] of [['继续草稿','草稿'],['编辑','已保存']]) {
      await button(opener).first().click();
      assert.equal(await title.inputValue(), content + '标题');
      assert.match(await body.innerText(), new RegExp(content + '正文'));
      for (const control of [title,body.locator('p').first()]) {
        const ratio = await contrast(control);
        assert.ok(ratio >= 4.5, 'editor text contrast ' + ratio + ' dark=' + dark);
      }
      await body.press('Escape');
      await dialog.waitFor({state:'hidden'});
    }
  }
});

test('documentation CLI copy, themes, diagrams and command tables fit desktop and mobile', async t => {
  const {page,url} = await open(t,'apps/docs','.vitepress/dist',{permissions:['clipboard-read','clipboard-write']});
  for (const width of [1280,390]) {
    await page.setViewportSize({width,height:800});
    await page.goto(url);
    await page.getByRole('link',{name:'安装命令行'}).click();
    const code = page.locator('.language-sh').first();
    await code.locator('button.copy').click({force:true});
    await page.waitForFunction(() => navigator.clipboard.readText().then(s => s.includes('scripts/install-cli.sh')));
    const text = await page.evaluate(() => navigator.clipboard.readText());
    assert.match(text,/sh \/tmp\/quiteer-install-cli.sh/);
    for (const route of ['guide/architecture','guide/state-machines','guide/ai-agents','reference/capabilities']) {
      await page.goto(new URL(route+'.html',url).href);
      for (const dark of [false,true]) {
        await page.evaluate(d => document.documentElement.classList.toggle('dark',d),dark);
        const article = page.locator('.vp-doc').last();
        assert.ok(await contrast(article.locator('h1')) >= 4.5);
        if (dark) assert.ok(await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme.includes('dark')));
        assert.equal(await page.evaluate(() => document.body.scrollWidth <= innerWidth + 1),true);
        for (const img of await article.locator('img').all()) {
          assert.ok(await img.evaluate(el => el.complete && el.naturalWidth > 0 && el.clientWidth <= el.parentElement.clientWidth + 1));
        }
        for (const token of await article.locator('td code').all()) {
          assert.equal(await token.evaluate(el => getComputedStyle(el).whiteSpace),'nowrap');
        }
      }
    }
  }
});

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

test('DeepSeek setup writes a project-bound DSH overlay and preserves personal profiles', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-dsh-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, 'home');
  const userConfig = path.join(home, '.dsh', 'cordis.patch.yml');
  fs.mkdirSync(path.dirname(userConfig), { recursive: true });
  fs.writeFileSync(userConfig, '# user profile\n');
  const cache = path.join(root, "影子 'cache");
  const script = fileURLToPath(new URL('../src/cli/daemon-cli.ts', import.meta.url));
  const paths = new Set<string>();
  for (const folder of ["中文 'A", 'another A']) {
    const project = path.join(root, folder);
    fs.mkdirSync(project);
    const setup = (disabled = 'repo-map') => JSON.parse(execFileSync(process.execPath, ['--import', 'tsx', script, 'setup', 'dsh',
      '--project', project, '--cache-dir', cache, '--disable=' + disabled, '--json'], { encoding: 'utf8',
      env: { ...process.env, HOME: home, USERPROFILE: home, DSH_HOME: path.dirname(userConfig) } }));
    const receipt = setup();
    assert.deepEqual(setup(), receipt);
    const [file] = receipt.written;
    assert.ok(file.startsWith(cache + path.sep));
    paths.add(file);
    const [{ insert: [entry] }, mask] = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.deepEqual(mask, { id: 'quiteer-loom', disabled: true });
    assert.equal(entry.id, 'quiteer-loom-project');
    assert.equal(entry.name, '@deepseek-ai/dsh-mcp-client');
    assert.equal(entry.config.transport, 'stdio');
    assert.equal(entry.config.serverName, 'loom');
    assert.deepEqual(entry.config.args.slice(-5), ['--project', fs.realpathSync(project), '--agent', 'deepseek', '--disable=repo-map']);
    assert.equal(entry.config.env.SHADOW_TOOLCHAIN_CACHE_DIR, fs.realpathSync(cache));
    const backups = () => fs.readdirSync(path.dirname(file)).filter(name => name.startsWith(path.basename(file) + '.bak.'));
    assert.deepEqual(backups(), []);
    const original = fs.readFileSync(file, 'utf8');
    setup('todos');
    assert.equal(backups().length, 1);
    assert.equal(fs.readFileSync(path.join(path.dirname(file), backups()[0]), 'utf8'), original);
    assert.deepEqual(fs.readdirSync(project), []);
  }
  assert.equal(paths.size, 2);
  assert.equal(fs.readFileSync(userConfig, 'utf8'), '# user profile\n');
});

test('DeepSeek setup passes every disabled capability and includes only requested external MCP servers', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-dsh-extensions-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const project = path.join(root, 'project');
  const bin = path.join(root, 'bin');
  const cache = path.join(root, 'cache');
  fs.mkdirSync(project);
  fs.mkdirSync(bin);
  const npx = path.join(bin, process.platform === 'win32' ? 'npx.exe' : 'npx');
  fs.writeFileSync(npx, '', { mode: 0o755 });
  const disable = '--disable=diagnostics,repo-map,ipc-impact,todos,snapshots,plugins';
  const script = fileURLToPath(new URL('../src/cli/daemon-cli.ts', import.meta.url));
  const setup = (...flags: string[]) => JSON.parse(execFileSync(process.execPath, ['--import', 'tsx', script, 'setup', 'deepseek',
    '--project', project, '--cache-dir', cache, '--json', disable, ...flags], { encoding: 'utf8',
    env: { ...process.env, PATH: bin + path.delimiter + process.env.PATH } }));
  const [file] = setup('--external-mcp=chrome-devtools,chrome-devtools').written;
  const [{ insert: [loom, chrome] }] = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(loom.config.args.at(-1), disable);
  assert.deepEqual(chrome.config, {
    serverName: 'chrome-devtools', transport: 'stdio', command: npx,
    args: ['-y', 'chrome-devtools-mcp@latest'], cwd: fs.realpathSync(project),
  });
  assert.throws(() => setup('--external-mcp=unknown'), /找不到外部 MCP 的启动程序：unknown/);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8'))[0].insert.length, 2);
  setup();
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8'))[0].insert.length, 1);
  assert.deepEqual(fs.readdirSync(project), []);
});

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

test('manual setup resolves platform tools and keeps Claude user settings', t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-desktop-tools-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const bin = path.join(home, 'tools with spaces');
  fs.mkdirSync(bin);
  const win = process.platform === 'win32';
  const npx = path.join(bin, win ? 'npx.exe' : 'npx');
  fs.writeFileSync(npx, '', { mode: 0o755 });
  const windowsMcp = path.join(bin, 'windows-mcp.exe');
  if (win) for (const file of [windowsMcp, path.join(bin, 'uvx.exe')]) fs.writeFileSync(file, '');
  const cli = fileURLToPath(new URL('../dist/cli/daemon-cli.js', import.meta.url));
  const project = path.join(home, 'project');
  fs.mkdirSync(project);
  const env = { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: home, PATH: bin,
    SHADOW_TOOLCHAIN_CACHE_DIR: path.join(home, 'cache'), UV_TOOL_DIR: path.join(home, 'uv-tools'), UV_TOOL_BIN_DIR: bin,
    APPDATA: path.join(home, 'roaming'), LOCALAPPDATA: path.join(home, 'local') };
  const run = (...args: string[]) => execFileSync(process.execPath, [cli, ...args], { env, encoding: 'utf8' });
  const detected = JSON.parse(run('external-mcp'));
  assert.equal(detected['chrome-devtools'].command, npx);
  assert.equal('peekaboo' in detected, process.platform === 'darwin');
  assert.equal('windows-mcp' in detected, win);
  if (win) {
    assert.deepEqual(detected['windows-mcp'], { command: windowsMcp, args: ['serve'] });
    fs.unlinkSync(windowsMcp);
    assert.deepEqual(JSON.parse(run('external-mcp'))['windows-mcp'], { command: path.join(bin, 'uvx.exe'), args: ['windows-mcp', 'serve'] });
  }
  const config = path.join(home, '.claude.json');
  fs.writeFileSync(config, JSON.stringify({ favorites: ['existing'], mcpServers: { personal: { command: 'mine' } } }));
  run('setup', 'claude-code', '--project', project);
  const current = JSON.parse(fs.readFileSync(config, 'utf8'));
  assert.deepEqual(current.favorites, ['existing']);
  assert.deepEqual(current.mcpServers.personal, { command: 'mine' });
  assert.deepEqual(current.mcpServers['chrome-devtools'], detected['chrome-devtools']);
});

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { parse as parseToml } from 'smol-toml';
import { parse as parseYaml } from 'yaml';
import { parse as parseJsonc } from 'jsonc-parser';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { editConfig } from '../src/cli/harness-config.js';

test('managed file edits preserve user settings and stop at collisions', () => {
  const mcp = { command: 'node', args: ['managed.js'] };
  for (const [format, original] of [['json','{\n // keep\n "mcpServers": {"other": {}}\n}'], ['toml','# keep\n[user]\nname = "me"\n'],
    ['dsh','# keep\n- id: personal\n  disabled: false\n']] as const) {
    const desired = format === 'dsh' ? { mcp: { insert: [{ id: 'quiteer-loom', config: { serverName: 'loom' } }] } } : { mcp };
    const first = editConfig(format, original, {}, desired);
    assert.deepEqual(first.conflicts, []);
    assert.equal(editConfig(format, first.text, first.claims, desired).text, first.text);
    const off = editConfig(format, first.text, first.claims, {});
    assert.match(off.text, /keep/);
    const decode = format === 'dsh' ? parseYaml : format === 'json' ? parseJsonc : parseToml;
    assert.deepEqual(decode(off.text), decode(original));
  }
  const existing = '{"mcpServers":{"shadow-toolchain":{"command":"mine"}}}';
  assert.equal(editConfig('json', existing, {}, { mcp }).text, existing);
  assert.throws(() => editConfig('json', '{bad', {}, { mcp }));
  assert.throws(() => editConfig('toml', '[[', {}, { mcp }));
});

test('startup installs five clients, off survives another startup, and an open MCP session detaches and reattaches', async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-attach-'));
  const client = new Client({ name:'hotplug-test', version:'1' });
  const stale = new Client({ name: 'other-workspace', version: '1' });
  t.after(async () => {
    try {
      await Promise.all([client.close(), stale.close()]);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
  for (const dir of ['.codex','.claude','.cursor','.gemini','.dsh','project','other']) fs.mkdirSync(path.join(home,dir));
  const env = { ...process.env, HOME: home, USERPROFILE: home, CODEX_HOME: path.join(home,'.codex'),
    DSH_HOME: path.join(home,'.dsh'), CLAUDE_CONFIG_DIR: path.join(home,'.claude'), SHADOW_TOOLCHAIN_CACHE_DIR: path.join(home,'cache') } as Record<string,string>;
  const script = fileURLToPath(new URL('../dist/cli/daemon-cli.js', import.meta.url));
  const run = async (action: string, project = 'project', ...extra: string[]) => JSON.parse((await promisify(execFile)(process.execPath,
    [script, 'harness', action, '--project', path.join(home,project), '--sidecar', process.execPath, ...extra], { env })).stdout);
  assert.equal((await run('sync')).agents.length, 5);
  const cursor = path.join(home,'.cursor','mcp.json');
  const state = path.join(home, '.config/quiteer-loom/harness/state.json');
  const before = [state, cursor].map(file => fs.readFileSync(file));
  for (const target of ['missing', '.cursor/mcp.json']) {
    await assert.rejects(run('sync', target), /项目目录无效/);
    assert.deepEqual([state, cursor].map(file => fs.readFileSync(file)), before);
  }
  const config = JSON.parse(fs.readFileSync(cursor,'utf8'));
  const command = config.mcpServers['shadow-toolchain'];
  config.mcpServers.personal = { command: 'other' };
  fs.writeFileSync(cursor, JSON.stringify(config));
  fs.mkdirSync(path.join(home, 'project', '.git'));
  await client.connect(new StdioClientTransport({ ...command, env, cwd: path.join(home, 'project') }));
  assert.ok((await client.listTools()).tools.some(x => x.name === 'list_sources'));
  await run('sync', 'project', '--disable=todos,plugins');
  assert.ok(!(await client.listTools()).tools.some(x => ['list_sources', 'add_todo'].includes(x.name)));
  await assert.rejects(client.callTool({ name:'list_sources',arguments:{} }), /关闭/);
  assert.deepEqual((await client.listPrompts()).prompts, []);
  await run('sync', 'project', '--disable=');
  assert.ok((await client.listTools()).tools.some(x => x.name === 'list_todos'));
  await run('off');
  assert.equal((await run('sync')).enabled, false);
  assert.deepEqual(JSON.parse(fs.readFileSync(cursor,'utf8')).mcpServers, { personal: { command: 'other' } });
  assert.deepEqual((await client.listTools()).tools, []);
  await assert.rejects(client.callTool({ name:'list_sources',arguments:{} }), /关闭|断开/);
  assert.deepEqual((await run('on')).errors, []);
  assert.ok((await client.listTools()).tools.length);
  await run('sync', 'other');
  assert.deepEqual((await client.listTools()).tools, []);
  await stale.connect(new StdioClientTransport({ ...command, env, cwd: path.join(home, 'project') }));
  assert.deepEqual((await stale.listTools()).tools, []);
  assert.deepEqual(fs.readdirSync(path.join(home,'project')), ['.git']);
  assert.deepEqual(fs.readdirSync(path.join(home,'other')), []);
});

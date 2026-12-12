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
import { editConfig } from '../../plugins/ai-harness/src/harness-config.js';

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
  let stopDaemon: (() => Promise<unknown>) | undefined;
  t.after(async () => {
    try {
      await Promise.all([client.close(), stale.close(), stopDaemon?.()]);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
  for (const dir of ['.codex','.claude','.cursor','.gemini','.dsh','project','other']) fs.mkdirSync(path.join(home,dir));
  const env = { ...process.env, HOME: home, USERPROFILE: home, CODEX_HOME: path.join(home,'.codex'),
    DSH_HOME: path.join(home,'.dsh'), CLAUDE_CONFIG_DIR: path.join(home,'.claude'), SHADOW_TOOLCHAIN_CACHE_DIR: path.join(home,'cache') } as Record<string,string>;
  const script = fileURLToPath(new URL('../dist/cli/daemon-cli.js', import.meta.url));
  const root = path.join(home, 'project');
  const exec = promisify(execFile);
  const plugin = async (...args: string[]) => JSON.parse((await exec(process.execPath,
    [script, 'plugin', ...args, '--project', root, '--json'], { env })).stdout);
  stopDaemon = () => exec(process.execPath, [script, 'stop', '--project', root], { env }).catch(() => {});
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
  const list = await plugin('list');
  const harness = list.result.find((item: { manifest: { id: string } }) => item.manifest.id === 'ai-harness');
  assert.equal(harness.category, 'ai-knowledge');
  assert.equal(harness.enabled, true);
  const checks = (await plugin('doctor', 'ai-harness')).result.checks;
  assert.deepEqual(checks.map((check: { key: string; status: string }) => [check.key, check.status]),
    ['codex', 'claude-code', 'cursor', 'antigravity', 'deepseek'].map(id => [id, 'pass']));
  const toolsBefore = await client.listTools();
  assert.equal((await plugin('disable', 'ai-harness')).result.status, 'disabled');
  assert.equal((await plugin('status')).result.plugins.find((item: { id: string }) => item.id === 'ai-harness').status, 'disabled');
  assert.deepEqual((await client.listTools()).tools, []);
  await assert.rejects(run('sync'), /已停用 AI 接入插件/);
  assert.equal((await run('status')).enabled, true);
  assert.ok((await plugin('doctor', 'ai-harness')).result.checks.every((check: { status: string }) => check.status === 'warn'));
  assert.equal((await plugin('enable', 'ai-harness')).result.status, 'idle');
  assert.deepEqual(await client.listTools(), toolsBefore);
  assert.equal((await plugin('config', 'set', 'ai-harness', '--key', 'deepseekProjectOverlay', '--value', 'false')).result.values.deepseekProjectOverlay, false);
  const overlay = () => exec(process.execPath, [script, 'setup', 'deepseek', '--project', root, '--json'], { env });
  await assert.rejects(overlay(), /已关闭 DeepSeek 项目启动配置/);
  assert.equal((await plugin('config', 'set', 'ai-harness', '--key', 'deepseekProjectOverlay', '--value', 'true')).result.values.deepseekProjectOverlay, true);
  assert.equal(JSON.parse((await overlay()).stdout).ok, true);
  assert.ok((await plugin('logs', 'ai-harness')).result.some((entry: { message: string }) => entry.message === 'Plugin disabled.'));
  assert.equal((await plugin('recover', 'ai-harness')).result.status, 'idle');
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

test('enabled contributions reconcile across five hosts and a live skill session', async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-contributions-'));
  const project = path.join(home, 'project');
  for (const dir of ['project', '.codex', '.claude', '.gemini', '.cursor', '.dsh']) fs.mkdirSync(path.join(home, dir));
  const env = { ...process.env, HOME: home, USERPROFILE: home, CODEX_HOME: path.join(home, '.codex'),
    CLAUDE_CONFIG_DIR: path.join(home, '.claude'), DSH_HOME: path.join(home, '.dsh') } as Record<string, string>;
  const script = fileURLToPath(new URL('../dist/cli/daemon-cli.js', import.meta.url));
  const exec = promisify(execFile);
  const run = (...args: string[]) => exec(process.execPath, [script, ...args, '--project', project, '--json'], { env });
  const client = new Client({ name: 'governance-test', version: '1' });
  t.after(async () => {
    await client.close();
    await run('stop').catch(() => {});
    fs.rmSync(home, { recursive: true, force: true });
  });
  for (const id of ['alpha', 'beta']) {
    const dir = path.join(home, '.config/quiteer-loom/plugins', id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'example.js'), `
      const rl = require('node:readline').createInterface({ input: process.stdin });
      rl.on('line', line => {
        const { id, method, params } = JSON.parse(line);
        if (id === undefined) return;
        const result = method === 'initialize' ? { protocolVersion: params.protocolVersion,
          capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } }
          : method === 'tools/list' ? { tools: [{ name: 'echo', inputSchema: { type: 'object' } }] }
          : { content: [{ type: 'text', text: 'ok' }] };
        console.log(JSON.stringify({ jsonrpc: '2.0', id, result }));
      });
    `);
    fs.writeFileSync(path.join(dir, 'plugin.json'), JSON.stringify({
      manifestVersion: 1, id, name: id, version: '1.0.0', description: id, category: 'ai-knowledge',
      tags: [], recommendedForStacks: [], runtimeMode: 'mcp-bridge', uiSurface: 'toggle',
      mcpServer: { command: 'node', args: ['example.js'] },
      skills: [{ name: id + '_read', description: 'Read', instructions: id + ' instructions' }],
    }));
  }
  await run('harness', 'sync', '--sidecar', process.execPath);
  await run('plugin', 'enable', 'beta');
  await run('plugin', 'enable', 'alpha');
  const files = ['.claude/.claude.json', '.gemini/config/mcp_config.json', '.cursor/mcp.json', '.codex/config.toml', '.dsh/cordis.patch.yml'];
  const read = (file: string) => fs.readFileSync(path.join(home, file), 'utf8');
  const before = files.map(read);
  assert.ok(before.every(text => text.includes('loom-alpha') && text.includes('loom-beta')));
  await run('harness', 'sync', '--sidecar', process.execPath);
  assert.deepEqual(files.map(read), before);
  const launcher = JSON.parse(read('.cursor/mcp.json')).mcpServers['shadow-toolchain'];
  await client.connect(new StdioClientTransport({ ...launcher, env, cwd: project }));
  assert.ok((await client.listPrompts()).prompts.some(entry => entry.name === 'alpha_read'));
  const proxy = new Client({ name: 'proxy-test', version: '1' });
  await proxy.connect(new StdioClientTransport({ ...JSON.parse(read('.cursor/mcp.json')).mcpServers['loom-alpha'], env, cwd: project }));
  t.after(() => proxy.close());
  assert.deepEqual((await proxy.listTools()).tools.map(tool => tool.name), ['alpha_echo']);
  assert.equal((await proxy.callTool({ name: 'alpha_echo', arguments: {} })).content[0].text, 'ok');
  const disabled = JSON.parse((await run('plugin', 'disable', 'alpha')).stdout);
  assert.deepEqual(disabled.toggle, { workspaceUpdated: true, enabled: false, harnessSync: 'completed' });
  await assert.rejects(proxy.callTool({ name: 'alpha_echo', arguments: {} }), /PLUGIN_DISABLED/);
  assert.ok(files.map(read).every(text => !text.includes('loom-alpha') && text.includes('loom-beta')));
  assert.ok(!(await client.listPrompts()).prompts.some(entry => entry.name === 'alpha_read'));
  assert.equal((await client.getPrompt({ name: 'beta_read' })).messages[0].content.text, 'beta instructions');
  const cursor = JSON.parse(read('.cursor/mcp.json'));
  cursor.mcpServers['loom-beta'].command = 'my-custom-launcher';
  fs.writeFileSync(path.join(home, '.cursor/mcp.json'), JSON.stringify(cursor));
  await assert.rejects(run('plugin', 'disable', 'beta'), (error: any) => {
    const reply = JSON.parse(error.stdout);
    assert.equal(error.code, 1);
    assert.ok(!reply.ok && reply.incomplete && reply.code === 'PLUGIN_CONFIG_INVALID');
    assert.deepEqual(reply.toggle, { workspaceUpdated: true, enabled: false, harnessSync: 'failed' });
    assert.match(reply.message, /已停用.*Harness/);
    return true;
  });
  const list = JSON.parse((await run('plugin', 'list')).stdout);
  assert.equal(list.result.find((item: any) => item.manifest.id === 'beta').enabled, false);
  assert.deepEqual(JSON.parse(read('.cursor/mcp.json')).mcpServers['loom-beta'], cursor.mcpServers['loom-beta']);
});

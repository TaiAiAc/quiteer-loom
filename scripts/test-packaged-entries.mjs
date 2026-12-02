// Run against an extracted Linux package from a checkout with npm dependencies installed.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, readFile, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

if (!process.argv[2]) throw new Error('Usage: node scripts/test-packaged-entries.mjs <extracted-deb-root>');

const image = path.resolve(process.argv[2]);
const cli = path.join(image, 'usr/bin/shadow-check');
const dist = path.join(image, 'usr/lib/Quiteer Loom/resources/toolchain/dist');
const temp = await mkdtemp(path.join(os.tmpdir(), 'loom-pkg-'));
const project = path.join(temp, 'project');
const home = path.join(temp, 'home');
const env = {
  HOME: home,
  PATH: path.dirname(process.execPath),
  SHADOW_TOOLCHAIN_CACHE_DIR: path.join(temp, 'cache'),
};
const exec = promisify(execFile);
const cmd = (binary, args) => exec(binary, [...args, '--project', project], {
  cwd: project, env, timeout: 5000,
});
const daemon = action => cmd(cli, ['daemon', action]);
const bundled = action => cmd(process.execPath, [path.join(dist, 'cli/daemon-cli.js'), action]);

async function checkMcp() {
  const client = new Client({ name: 'package-regression', version: '1' });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [path.join(dist, 'mcp/server.js'), '--project', project],
    cwd: project, env,
  });
  try {
    await client.connect(transport, { timeout: 5000 });
    const { tools } = await client.listTools();
    assert.ok(tools.some(tool => tool.name === 'list_todos'));
    const result = await client.callTool({ name: 'list_todos', arguments: {} });
    assert.ok(!result.isError);
    assert.match(result.content[0].text, /0 items/);
    console.log('MCP initialize, tools/list, list_todos passed', client.getServerVersion());
  } finally {
    await client.close();
  }
}

await mkdir(home);
await mkdir(project);
try {
  await daemon('start');
  // Starting the process returns before its socket becomes ready.
  let health;
  for (let attempt = 0; attempt < 25; attempt++) {
    try {
      health = JSON.parse((await daemon('status')).stdout);
      break;
    } catch (err) {
      if (attempt === 24) throw err;
      await delay(100);
    }
  }
  assert.equal(health.projectRoot, project);
  assert.ok(health.pid > 0);
  console.log('daemon start/status passed', { pid: health.pid });
  await checkMcp();
  await cmd(cli, ['todo', 'add', 'keep across crash']);
  const store = path.join(health.shadowDir, 'todos.json');
  const before = await readFile(store);
  process.kill(health.pid, 'SIGKILL');
  for (let attempt = 0; attempt < 25; attempt++) {
    try { await cmd(cli, ['status', '--strict']); }
    catch (err) { assert.equal(err.code, 1); break; }
    assert.ok(attempt < 24, 'killed fixture still responds');
    await delay(100);
  }
  const rebound = await exec(cli, ['bootstrap', '--strict', '--project', project,
    '--cache-dir', env.SHADOW_TOOLCHAIN_CACHE_DIR], { cwd: project, env, timeout: 20_000 });
  assert.match(rebound.stdout, /Session Bound/);
  const recovered = JSON.parse((await daemon('status')).stdout);
  assert.equal(recovered.projectRoot, project);
  assert.notEqual(recovered.pid, health.pid);
  assert.deepEqual(await readFile(store), before);
  console.log('bootstrap recovered killed daemon and preserved todos');
  await daemon('stop');
  // Confirm through an independent entry that stop actually shut down the listener.
  for (let attempt = 0; attempt < 25; attempt++) {
    try {
      await bundled('status');
    } catch (err) {
      assert.equal(err.code, 1);
      assert.match(err.stderr, /is not running/);
      break;
    }
    assert.ok(attempt < 24, 'daemon still answers health after stop');
    await delay(100);
  }
  assert.deepEqual(await readdir(project), []);
  console.log('daemon stop passed; fixture directory is empty');
} finally {
  // Also stop this isolated instance if a regression interrupts the test.
  await bundled('stop').catch(() => {});
  await rm(temp, { recursive: true, force: true });
}

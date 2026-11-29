#!/usr/bin/env node
/**
 * Quiteer Loom 一键冒烟自检脚本（npm run doctor）
 * 用于周一首次本地构建后快速验证全链路环境、Rust CLI、工具链产物与运行前提。
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const results = [];

function check(name, fn) {
  try {
    const detail = fn();
    results.push({ name, ok: true, detail });
    console.log(`  [OK]   ${name} — ${detail}`);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    results.push({ name, ok: false, detail });
    console.log(`  [WARN] ${name} — ${detail}`);
  }
}

console.log('\nQuiteer Loom Doctor · 全链路自检\n');

check('Node.js 运行时', () => {
  const major = Number(process.versions.node.split('.')[0]);
  if (major < 18) throw new Error(`当前 Node ${process.versions.node}，需要 >= 18`);
  return `v${process.versions.node}`;
});

check('Toolchain 编译产物', () => {
  const daemonJs = path.join(rootDir, 'modules/toolchain/dist/cli/daemon-cli.js');
  const mcpJs = path.join(rootDir, 'modules/toolchain/dist/mcp/server.js');
  if (!fs.existsSync(daemonJs) || !fs.existsSync(mcpJs)) {
    throw new Error('未找到 dist 产物，请先运行 npm run build:all');
  }
  return 'daemon-cli.js + mcp/server.js 就绪';
});

check('Oxlint 内置依赖', () => {
  const oxlintDir = path.join(rootDir, 'node_modules/oxlint');
  if (!fs.existsSync(oxlintDir)) {
    throw new Error('未在 node_modules 找到 oxlint，请运行 npm install');
  }
  return 'node_modules/oxlint 已就绪';
});

check('Rust shadow-check 二进制与 map 子命令', () => {
  const ext = process.platform === 'win32' ? '.exe' : '';
  const candidates = [
    path.join(rootDir, 'target/release', `shadow-check${ext}`),
    path.join(rootDir, 'target/debug', `shadow-check${ext}`),
  ];
  const bin = candidates.find((p) => fs.existsSync(p));
  if (!bin) throw new Error('未找到编译后的 shadow-check，请运行 cargo build --release -p shadow-check');
  const out = execFileSync(bin, ['map', '--budget', '300', '--project', rootDir], {
    encoding: 'utf8',
    timeout: 5000,
  });
  const firstLine = out.split(/\r?\n/)[0] || '';
  return firstLine;
});

check('影子缓存目录可写性', () => {
  const cacheDir = path.join(os.homedir(), '.cache', 'shadow-toolchain');
  fs.mkdirSync(cacheDir, { recursive: true });
  const probe = path.join(cacheDir, '.doctor-probe');
  fs.writeFileSync(probe, 'ok', 'utf8');
  fs.unlinkSync(probe);
  return cacheDir;
});

check('外部生态运行器 (npx / uvx)', () => {
  const has = (cmd) => {
    try {
      execFileSync(cmd, ['--version'], { stdio: 'ignore', timeout: 3000 });
      return true;
    } catch {
      return false;
    }
  };
  const npxOk = has('npx');
  const uvxOk = has('uvx');
  if (!npxOk) throw new Error('未检测到 npx（影响 Chrome DevTools MCP / Peekaboo）');
  return `npx=就绪, uvx=${uvxOk ? '就绪' : '未安装（仅 Windows-MCP 需要）'}`;
});

const passed = results.filter((r) => r.ok).length;
console.log(`\n自检完成：${passed}/${results.length} 项通过。\n`);
if (passed < results.length) {
  process.exitCode = 0; // 提示警告但不强行中断引导
}

#!/usr/bin/env node
/**
 * 将 Rust shadow-check 二进制与 Node 工具链（shadow-daemon / shadow-mcp / oxlint）
 * 统一准备到 apps/desktop/src-tauri/binaries 与 resources/toolchain，
 * 供 Tauri 2 打包进桌面端安装包，实现核心能力随包内置、零额外安装。
 */
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tauriDir = path.join(rootDir, 'apps', 'desktop', 'src-tauri');
const binDir = path.join(tauriDir, 'binaries');
const resDir = path.join(tauriDir, 'resources', 'toolchain');

function detectTargetTriple() {
  if (process.env.TAURI_TARGET_TRIPLE) return process.env.TAURI_TARGET_TRIPLE;
  try {
    const info = execSync('rustc -vV', { encoding: 'utf8' });
    const m = info.match(/host:\s*(\S+)/);
    if (m) return m[1];
  } catch {
    // fallback below
  }
  const plat = process.platform;
  const arch = process.arch;
  if (plat === 'darwin') return arch === 'arm64' ? 'aarch64-apple-darwin' : 'x86_64-apple-darwin';
  if (plat === 'win32') return 'x86_64-pc-windows-msvc';
  return 'x86_64-unknown-linux-gnu';
}

function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isDirectory()) copyDir(s, d);
    else fs.copyFileSync(s, d);
  }
}

const triple = detectTargetTriple();
const isWin = triple.includes('windows');
const ext = isWin ? '.exe' : '';

fs.mkdirSync(binDir, { recursive: true });
fs.rmSync(resDir, { recursive: true, force: true });
fs.mkdirSync(resDir, { recursive: true });

// 1. 复制纯 Rust shadow-check sidecar
const rustCandidates = [
  path.join(rootDir, 'target', triple, 'release', `shadow-check${ext}`),
  path.join(rootDir, 'target', 'release', `shadow-check${ext}`),
];
const rustBin = rustCandidates.find((p) => fs.existsSync(p));
if (rustBin) {
  const dest = path.join(binDir, `shadow-check-${triple}${ext}`);
  fs.copyFileSync(rustBin, dest);
  if (!isWin) fs.chmodSync(dest, 0o755);
  console.log(`[prepare-sidecars] Bundled Rust sidecar -> ${path.relative(rootDir, dest)}`);
} else {
  console.warn('[prepare-sidecars] Warning: shadow-check release binary not found; run `cargo build --release -p shadow-check` first.');
}

// 2. 复制编译后的 toolchain dist 与核心运行时依赖（含 oxlint / @oxlint/migrate）
const tcDist = path.join(rootDir, 'modules', 'toolchain', 'dist');
if (fs.existsSync(tcDist)) {
  copyDir(tcDist, path.join(resDir, 'dist'));
  fs.copyFileSync(
    path.join(rootDir, 'modules', 'toolchain', 'package.json'),
    path.join(resDir, 'package.json'),
  );
  console.log('[prepare-sidecars] Bundled toolchain dist -> resources/toolchain/dist');
} else {
  console.warn('[prepare-sidecars] Warning: modules/toolchain/dist not found; run `npm run build:all` first.');
}

const runtimePkgs = ['oxlint', '@oxlint', '@modelcontextprotocol', 'chokidar', 'zod'];
const rootNm = path.join(rootDir, 'node_modules');
for (const pkg of runtimePkgs) {
  const srcPkg = path.join(rootNm, pkg);
  if (fs.existsSync(srcPkg)) {
    copyDir(srcPkg, path.join(resDir, 'node_modules', pkg));
    console.log(`[prepare-sidecars] Bundled runtime dep -> ${pkg}`);
  }
}

// 3. 复制内置插件（含飞书表格与扫码登录模块）至 resources/plugins
const builtinPluginsSrc = path.join(rootDir, 'modules', 'plugins');
const builtinPluginsDst = path.join(tauriDir, 'resources', 'plugins');
if (fs.existsSync(builtinPluginsSrc)) {
  fs.rmSync(builtinPluginsDst, { recursive: true, force: true });
  copyDir(builtinPluginsSrc, builtinPluginsDst);
  console.log('[prepare-sidecars] Bundled built-in plugins -> resources/plugins');
}

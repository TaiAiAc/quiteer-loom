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
const strictCi = process.env.CI === 'true' || process.argv.includes('--strict');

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

let missingCritical = false;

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
  missingCritical = true;
  console.error('[prepare-sidecars] Missing shadow-check release binary; run `cargo build --release -p shadow-check` first.');
}

// 2. 复制编译后的 toolchain dist（含 shadow-daemon / shadow-mcp）与核心运行时依赖（含 oxlint）
const tcDist = path.join(rootDir, 'modules', 'toolchain', 'dist');
const daemonEntry = path.join(tcDist, 'cli', 'daemon-cli.js');
if (fs.existsSync(daemonEntry)) {
  copyDir(tcDist, path.join(resDir, 'dist'));
  copyDir(path.join(rootDir, 'modules/toolchain/runtime'), path.join(resDir, 'runtime'));
  fs.copyFileSync(
    path.join(rootDir, 'modules', 'toolchain', 'package.json'),
    path.join(resDir, 'package.json'),
  );
  console.log('[prepare-sidecars] Bundled toolchain dist (shadow-daemon + shadow-mcp) -> resources/toolchain/dist');
} else {
  missingCritical = true;
  console.error('[prepare-sidecars] Missing modules/toolchain/dist/cli/daemon-cli.js; run `npm run build:ts` first.');
}

// Ask npm for the installed production dependency graph so nested versions,
// platform-specific packages and MCP transitive dependencies survive packaging.
const toolchainDir = path.join(rootDir, 'modules', 'toolchain');
const runtimePaths = execSync('npm ls --workspace @shadow/module-toolchain --omit=dev --all --parseable', {
  cwd: rootDir, encoding: 'utf8',
}).trim().split(/\r?\n/);
for (const pkg of runtimePaths) {
  if (pkg === rootDir || fs.realpathSync(pkg) === fs.realpathSync(toolchainDir)) continue;
  const base = pkg.startsWith(toolchainDir + path.sep) ? toolchainDir : rootDir;
  const relative = path.relative(base, pkg);
  if (!relative.startsWith('node_modules' + path.sep)) throw new Error(`Unexpected npm package path: ${pkg}`);
  fs.cpSync(pkg, path.join(resDir, relative), {
    recursive: true, dereference: true,
    filter: src => src === pkg || path.basename(src) !== 'node_modules',
  });
}
if (!fs.existsSync(path.join(resDir, 'node_modules/skills/bin/cli.mjs'))) {
  throw new Error('Missing the bundled Skills installer');
}
console.log('[prepare-sidecars] Bundled toolchain production dependencies');

// 3. 复制内置插件（含飞书表格与扫码登录模块）至 resources/plugins
const builtinPluginsSrc = path.join(rootDir, 'modules', 'plugins');
const builtinPluginsDst = path.join(tauriDir, 'resources', 'plugins');
if (fs.existsSync(builtinPluginsSrc)) {
  fs.rmSync(builtinPluginsDst, { recursive: true, force: true });
  for (const plugin of fs.readdirSync(builtinPluginsSrc, { withFileTypes: true })) {
    if (!plugin.isDirectory()) continue;
    const from = path.join(builtinPluginsSrc, plugin.name);
    const to = path.join(builtinPluginsDst, plugin.name);
    if (['ai-harness', 'frontend-diagnostics'].includes(plugin.name)) {
      if (!fs.existsSync(path.join(from, 'dist', 'index.js'))) {
        missingCritical = true;
        console.error(`[prepare-sidecars] Missing compiled ${plugin.name} plugin; run npm run build:ts.`);
        continue;
      }
      fs.mkdirSync(to, { recursive: true });
      for (const name of ['plugin.json', 'package.json']) fs.copyFileSync(path.join(from, name), path.join(to, name));
      copyDir(path.join(from, 'dist'), path.join(to, 'dist'));
      continue;
    }
    if (plugin.name !== 'feishu-tables') {
      copyDir(from, to);
      continue;
    }
    // Distribute the integration and installer scripts only. The user's CLI is installed on demand.
    fs.mkdirSync(path.join(to, 'src'), { recursive: true });
    for (const name of ['plugin.json', 'package.json', 'README.md']) fs.copyFileSync(path.join(from, name), path.join(to, name));
    for (const entry of fs.readdirSync(path.join(from, 'src'), { withFileTypes: true })) {
      if (entry.isFile() && entry.name.endsWith('.mjs')) fs.copyFileSync(path.join(from, 'src', entry.name), path.join(to, 'src', entry.name));
    }
  }
  copyDir(path.join(rootDir, 'plugins', 'sentry-observability'), path.join(builtinPluginsDst, 'sentry-observability'));
  for (const id of ['port-radar', 'git-safety']) {
    const from = path.join(rootDir, 'plugins', id);
    const to = path.join(builtinPluginsDst, id);
    fs.mkdirSync(to, { recursive: true });
    for (const name of ['plugin.json', 'doctor.mjs']) fs.copyFileSync(path.join(from, name), path.join(to, name));
    if (id === 'git-safety') {
      if (!fs.existsSync(path.join(from, 'dist', 'index.js'))) {
        missingCritical = true;
        console.error('[prepare-sidecars] Missing compiled git-safety plugin; run npm run build:ts.');
        continue;
      }
      fs.copyFileSync(path.join(from, 'package.json'), path.join(to, 'package.json'));
      copyDir(path.join(from, 'dist'), path.join(to, 'dist'));
    }
  }
  console.log('[prepare-sidecars] Bundled built-in plugins -> resources/plugins');
}

// Release jobs run on a native runner for each installer architecture.
const runtimeArch = process.arch === 'x64' ? 'x86_64' : process.arch === 'arm64' ? 'aarch64' : process.arch;
const runtimeOs = { win32: 'windows', darwin: 'darwin', linux: 'linux' }[process.platform];
if (!triple.startsWith(`${runtimeArch}-`) || !triple.includes(runtimeOs)) {
  throw new Error(`Prepare the Node runtime on a ${triple} runner.`);
}
const runtimeDir = path.join(resDir, 'bin');
fs.mkdirSync(runtimeDir, { recursive: true });
fs.copyFileSync(process.execPath, path.join(runtimeDir, `node${ext}`));
if (!isWin) fs.chmodSync(path.join(runtimeDir, 'node'), 0o755);
const nodeDir = path.dirname(process.execPath);
const license = [path.join(nodeDir, 'LICENSE'), path.resolve(nodeDir, '../LICENSE'), '/usr/share/doc/nodejs/copyright'].find(p => fs.existsSync(p));
if (!license) throw new Error(`Cannot find the Node license for ${process.execPath}`);
fs.copyFileSync(license, path.join(runtimeDir, 'LICENSE-node'));
console.log(`[prepare-sidecars] Bundled Node ${process.versions.node} for desktop plugins`);

if (strictCi && missingCritical) {
  console.error('[prepare-sidecars] Fatal: critical sidecar or daemon-cli.js missing in CI/strict mode.');
  process.exit(1);
}

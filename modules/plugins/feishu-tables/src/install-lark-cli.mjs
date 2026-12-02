import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execute = promisify(execFile);
export const CLI_VERSION = '1.0.100';
// From @larksuite/cli@1.0.100/checksums.txt. Digests cover the release archives.
const archives = {
  'win32-x64': ['windows-amd64.zip', '93118ca1992b4e5f1a40c14301f6fbde703d5e9160a9113099e409b4bd1c1d8d'],
  'win32-arm64': ['windows-arm64.zip', '69bdaad4925567165086109b2ee02352dc81dc6b90e994095b14638e5cb8709e'],
  'darwin-x64': ['darwin-amd64.tar.gz', '7f5d442e5da3ae62b03a5b552880b651637b16b2eed91b588afaca6d72a6643a'],
  'darwin-arm64': ['darwin-arm64.tar.gz', 'd068a27f608335016a8a7fb1b3cd1fccfb96bda92075a027e2bf1c4c23134e30'],
  'linux-x64': ['linux-amd64.tar.gz', 'cd7363f731c9e5dd2becd909837922cffea8aad229d581a84eb13c6aa0ce6808'],
  'linux-arm64': ['linux-arm64.tar.gz', '166e95ffaec34f82123f50316480250329884c09e71a6f92313047e2c5c3fa5d'],
  'linux-riscv64': ['linux-riscv64.tar.gz', '44ac87c24dab31c840abf0c7fe7cd7ad5b88b5b72b876c5fac866527b0d48022'],
};
const win = process.platform === 'win32';
const binary = win ? 'lark-cli.exe' : 'lark-cli';
const loomConfig = path.join(os.homedir(), '.config', 'quiteer-loom');
const toolsDir = path.join(loomConfig, 'tools', 'lark-cli');
const installDir = path.join(toolsDir, CLI_VERSION);
const managedCli = path.join(installDir, binary);
let resolved;

async function compatible(file) {
  try {
    const { stdout } = await execute(file, ['--version'], { timeout: 5000, windowsHide: true });
    const version = /lark-cli version v?(\d+)\.(\d+)\.(\d+)/i.exec(stdout);
    if (!version) return false;
    const [, major, minor, patch] = version.map(Number);
    return major > 1 || (major === 1 && (minor > 0 || patch >= 100));
  } catch { return false; }
}

function npmBinary(dir) {
  return path.join(dir, 'node_modules', '@larksuite', 'cli', 'bin', binary);
}

function candidates() {
  const dirs = (process.env.PATH || '').split(path.delimiter).filter(p => path.isAbsolute(p));
  if (win && process.env.APPDATA) dirs.push(path.join(process.env.APPDATA, 'npm'));
  if (!win) dirs.push('/usr/local/bin', '/opt/homebrew/bin');
  const paths = new Set([managedCli]);
  for (const dir of dirs) {
    const exe = path.join(dir, binary);
    if (fs.existsSync(exe)) {
      try {
        const real = fs.realpathSync(exe);
        paths.add(real.endsWith(`${path.sep}scripts${path.sep}run.js`) ? path.resolve(path.dirname(real), '../bin', binary) : real);
      } catch { /* A stale PATH entry does not prevent installing a working CLI. */ }
    }
    if (win) {
      paths.add(npmBinary(dir));
      const shim = path.join(dir, 'lark-cli.cmd');
      if (fs.existsSync(shim)) {
        try {
          const target = /^"([^"\r\n]+\\lark-cli\.cmd)"\s+%[*]/im.exec(fs.readFileSync(shim, 'utf8'))?.[1];
          if (target && path.isAbsolute(target)) paths.add(npmBinary(path.dirname(target)));
        } catch { /* Ignore an unreadable or obsolete launcher. */ }
      }
    }
  }
  return paths;
}

export async function findLarkCli() {
  if (resolved && fs.existsSync(resolved)) return resolved;
  for (const file of candidates()) {
    if (fs.existsSync(file) && await compatible(file)) return resolved = file;
  }
  return null;
}

function samePath(a, b) {
  return path.relative(a, b) === '';
}

// A global npm prefix can belong to a different Node version than the one on PATH.
// Ask the owning npm for its global root before allowing it to remove the package.
async function findOwningNpm(file) {
  const packageDir = path.dirname(path.dirname(file));
  const modules = path.dirname(path.dirname(packageDir));
  if (!samePath(file, path.join(modules, '@larksuite', 'cli', 'bin', binary)) || path.basename(modules) !== 'node_modules') return null;
  try {
    if (JSON.parse(fs.readFileSync(path.join(packageDir, 'package.json'), 'utf8')).name !== '@larksuite/cli') return null;
    if (!samePath(fs.realpathSync(file), path.join(fs.realpathSync(modules), '@larksuite', 'cli', 'bin', binary))) return null;
  } catch { return null; }
  const prefix = win ? path.dirname(modules) : path.dirname(path.dirname(modules));
  const dirs = new Set([win ? prefix : path.join(prefix, 'bin'), ...(process.env.PATH || '').split(path.delimiter)]);
  for (const dir of dirs) {
    if (!path.isAbsolute(dir)) continue;
    const node = path.join(dir, win ? 'node.exe' : 'node');
    const npm = win ? path.join(dir, 'node_modules', 'npm', 'bin', 'npm-cli.js') : path.join(dir, 'npm');
    if (!fs.existsSync(node) || !fs.existsSync(npm)) continue;
    try {
      const script = fs.realpathSync(npm);
      if (path.basename(script) !== 'npm-cli.js') continue;
      const { stdout } = await execute(node, [script, 'root', '--global'], {
        cwd: os.homedir(), timeout: 5000, windowsHide: true,
      });
      if (samePath(fs.realpathSync(stdout.trim()), fs.realpathSync(modules))) return { node, script, prefix };
    } catch { /* Other Node installations may use another global root. */ }
  }
  return null;
}

function ownsManagedCli() {
  try {
    const file = fs.lstatSync(managedCli);
    return file.isFile() && samePath(fs.realpathSync(managedCli),
      path.join(fs.realpathSync(path.dirname(loomConfig)), 'quiteer-loom', 'tools', 'lark-cli', CLI_VERSION, binary));
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return false;
    throw new Error('无法检查飞书 CLI 安装目录，请检查目录的读取权限。');
  }
}

async function inspectInstallation() {
  // A damaged download must still be removable even if --version cannot run.
  if (ownsManagedCli()) return { source: 'managed', executable: managedCli };
  const executable = await findLarkCli();
  if (executable) {
    const npm = await findOwningNpm(executable);
    return { executable, source: npm ? 'npm' : 'external', npm };
  }
  // Older global releases can still be removed using their original npm.
  for (const file of candidates()) {
    if (!fs.existsSync(file)) continue;
    const npm = await findOwningNpm(file);
    if (npm) return { executable: file, source: 'npm', npm };
  }
  return null;
}

export async function getCliInstallation() {
  const found = await inspectInstallation();
  return found ? { source: found.source, executable: found.executable } : null;
}

export async function uninstallLarkCli({ confirmed, expected } = {}) {
  if (confirmed !== true) throw new Error('卸载飞书 CLI 需要确认。命令行请添加 --yes。');
  const target = await inspectInstallation();
  if (!target) return { removed: false };
  if (expected && !samePath(target.executable, expected)) throw new Error('飞书 CLI 的安装位置已变化，请刷新后重新确认。');
  if (target.source === 'managed') {
    if (!ownsManagedCli()) {
      if (!fs.existsSync(managedCli)) return { removed: false };
      throw new Error('飞书 CLI 的安装位置已变化，请刷新后重新确认。');
    }
    try {
      fs.unlinkSync(managedCli);
    } catch (error) {
      if (error.code === 'ENOENT') return { removed: false };
      throw new Error('无法移除飞书 CLI，请关闭正在使用它的程序，并检查安装目录的写入权限。');
    }
    // Only remove empty installer directories. Credentials and archives live elsewhere.
    for (const dir of [installDir, toolsDir]) {
      try { fs.rmdirSync(dir); } catch { /* Other versions, user files or an installation may still exist. */ }
    }
  } else if (target.npm) {
    const { node, script, prefix } = target.npm;
    try {
      await execute(node, [script, 'uninstall', '--global', '--prefix', prefix, '--ignore-scripts', '--no-audit', '--no-fund', '@larksuite/cli'],
        { cwd: os.homedir(), timeout: 60_000, windowsHide: true });
    } catch {
      throw new Error('npm 未能卸载飞书 CLI，请关闭正在使用它的程序，并检查全局安装目录的写入权限。');
    }
    if (fs.existsSync(target.executable)) throw new Error('npm 执行后仍检测到该副本，请检查原安装位置。');
  } else {
    throw new Error(`这份飞书 CLI 由其他工具管理，请从原安装工具卸载。安装位置：${target.executable}`);
  }
  resolved = undefined;
  return { removed: true, source: target.source };
}

function prepareToolDirectories(directories) {
  for (const dir of directories) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (!fs.lstatSync(dir).isDirectory()) throw new Error('飞书 CLI 安装目录已重定向，请检查后重试。');
  }
}

export async function ensureLarkCli() {
  const present = await findLarkCli();
  if (present) return present;
  const asset = archives[`${process.platform}-${process.arch}`];
  if (!asset) throw new Error('这个系统暂时没有可安装的官方飞书 CLI。');
  const filename = `lark-cli-${CLI_VERSION}-${asset[0]}`;
  const parents = [loomConfig, path.dirname(toolsDir), toolsDir];
  prepareToolDirectories(parents);
  const temp = fs.mkdtempSync(path.join(toolsDir, '.install-'));
  try {
    const archive = path.join(temp, filename);
    const sources = [`https://github.com/larksuite/cli/releases/download/v${CLI_VERSION}/${filename}`,
      `https://registry.npmmirror.com/-/binary/lark-cli/v${CLI_VERSION}/${filename}`];
    let downloaded = false;
    for (const url of sources) {
      try {
        const response = await fetch(url, { signal: AbortSignal.timeout(90_000) });
        if (!response.ok) continue;
        const data = Buffer.from(await response.arrayBuffer());
        if (createHash('sha256').update(data).digest('hex') !== asset[1]) continue;
        fs.writeFileSync(archive, data);
        downloaded = true;
        break;
      } catch {
        // Retry against the second upstream distribution source.
      }
    }
    if (!downloaded) throw new Error('未能下载并校验飞书 CLI，请检查网络后重试。');
    const stage = path.join(temp, 'bin');
    fs.mkdirSync(stage);
    if (win) {
      try {
        await execute('tar.exe', ['-xf', archive, '-C', stage], { windowsHide: true });
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        await execute('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
          'Add-Type -AssemblyName System.IO.Compression.FileSystem; [IO.Compression.ZipFile]::ExtractToDirectory($env:LOOM_ARCHIVE, $env:LOOM_DEST)'],
        { env: { ...process.env, LOOM_ARCHIVE: archive, LOOM_DEST: stage }, windowsHide: true });
      }
    } else {
      await execute('tar', ['-xzf', archive, '-C', stage]);
      fs.chmodSync(path.join(stage, binary), 0o755);
    }
    if (!await compatible(path.join(stage, binary))) throw new Error('飞书 CLI 安装校验失败。');
    prepareToolDirectories([...parents, installDir]);
    const previous = fs.lstatSync(managedCli, { throwIfNoEntry: false });
    if (previous && !previous.isFile()) throw new Error('飞书 CLI 安装位置已被其他文件占用，请检查后重试。');
    // Publish a complete executable, including when two windows start installation.
    try { fs.renameSync(path.join(stage, binary), managedCli); }
    catch (error) { if (!await compatible(managedCli)) throw error; }
    return resolved = managedCli;
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
}

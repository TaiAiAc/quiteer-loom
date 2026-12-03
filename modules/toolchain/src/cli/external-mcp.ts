import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

type Launch = { command: string; args: string[] };

function findExecutable(files: string[]) {
  return files.find(file => {
    if (!path.isAbsolute(file)) return false;
    try {
      fs.accessSync(file, fs.constants.X_OK);
      return fs.statSync(file).isFile();
    } catch { return false; }
  });
}

/** Resolve paths in the setup process. A GUI client can inherit a different PATH. */
export function externalMcpServers(): Record<string, Launch> {
  const servers: Record<string, Launch> = {};
  const win = process.platform === 'win32';
  const home = os.homedir();
  const dirs = (process.env.PATH ?? '').split(path.delimiter).map(dir => dir.replace(/^"|"$/g, '')).filter(dir => path.isAbsolute(dir));
  const localBin = path.join(home, '.local', 'bin');
  // Standard Windows npm supplies npx.cmd. Start its JS entry directly over stdio.
  const nodeDirs = [path.dirname(process.execPath), ...dirs];
  const npxJs = win && findExecutable(nodeDirs.map(dir => path.join(dir, 'node_modules', 'npm', 'bin', 'npx-cli.js')));
  const npx = findExecutable((win ? dirs : [...dirs, '/opt/homebrew/bin', '/usr/local/bin'])
    .map(dir => path.join(dir, win ? 'npx.exe' : 'npx')));
  const runner = npx ? { command: npx, args: [] } : npxJs ? { command: process.execPath, args: [npxJs] } : undefined;
  if (runner) {
    servers['chrome-devtools'] = { command: runner.command, args: [...runner.args, '-y', 'chrome-devtools-mcp@latest'] };
    if (process.platform === 'darwin') servers.peekaboo = { command: runner.command, args: [...runner.args, '-y', '@steipete/peekaboo', 'mcp'] };
  }
  if (win) {
    const tools = process.env.UV_TOOL_DIR || path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'uv', 'tools');
    const binDirs = [process.env.UV_TOOL_BIN_DIR || localBin, localBin, ...dirs];
    const desktop = findExecutable([...binDirs.map(dir => path.join(dir, 'windows-mcp.exe')), path.join(tools, 'windows-mcp', 'Scripts', 'windows-mcp.exe')]);
    const winget = path.join(process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'Microsoft', 'WinGet');
    const uvx = findExecutable([...binDirs, path.join(winget, 'Links'),
      path.join(winget, 'Packages', 'astral-sh.uv_Microsoft.Winget.Source_8wekyb3d8bbwe')].map(dir => path.join(dir, 'uvx.exe')));
    if (desktop) servers['windows-mcp'] = { command: desktop, args: ['serve'] };
    else if (uvx) servers['windows-mcp'] = { command: uvx, args: ['windows-mcp', 'serve'] };
  }
  return servers;
}

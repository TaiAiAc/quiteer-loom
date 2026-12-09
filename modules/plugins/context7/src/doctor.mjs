import fs from 'node:fs';
import path from 'node:path';

const packageName = '@upstash/context7-mcp';
const installCmd = `npm i -g ${packageName}`;
export const npxArgs = ['-y', packageName];

export function findExecutable(name, env = process.env, platform = process.platform) {
  const windows = platform === 'win32';
  const extensions = windows ? ['.exe', '.com', '.cmd', '.bat'] : [''];
  for (const dir of (env.PATH ?? env.Path ?? '').split(path.delimiter)) {
    const directory = dir.replace(/^"|"$/g, '');
    if (!path.isAbsolute(directory)) continue;
    for (const extension of extensions) {
      const candidate = path.join(directory, name + extension);
      try {
        if (!fs.statSync(candidate).isFile()) continue;
        fs.accessSync(candidate, windows ? fs.constants.F_OK : fs.constants.X_OK);
        return candidate;
      } catch { /* The candidate is absent or inaccessible. */ }
    }
  }
}

export function doctor({ config = {} } = {}, {
  nodeVersion = process.versions.node, env = process.env, lookup = name => findExecutable(name, env),
} = {}) {
  const [major, minor, patch] = nodeVersion.split('.').map(Number);
  const nodeReady = major > 20 || major === 20 && (minor > 18 || minor === 18 && patch >= 1);
  const mcp = lookup('context7-mcp');
  const npx = lookup('npx');
  const cli = lookup('ctx7');
  const key = config.CONTEXT7_API_KEY || env.CONTEXT7_API_KEY;

  return [
    {
      key: 'node', label: 'Node.js', status: nodeReady ? 'pass' : 'fail', version: nodeVersion,
      ...(!nodeReady && { detail: 'Context7 MCP requires Node.js 20.18.1 or newer.' }),
    },
    {
      key: 'mcp', label: 'Context7 MCP', status: mcp ? 'pass' : npx ? 'warn' : 'fail',
      ...(mcp ? { detail: 'Found context7-mcp on PATH.' } : npx
        ? { detail: 'npx can fetch Context7 MCP on first use.', installCmd: `npx ${npxArgs.join(' ')}` }
        : { detail: 'Neither context7-mcp nor npx was found on PATH.', installCmd }),
    },
    {
      key: 'cli', label: 'ctx7 CLI', status: cli ? 'pass' : 'warn',
      detail: cli ? 'Found ctx7 on PATH.' : 'The optional Context7 CLI was not found on PATH.',
      ...(!cli && { installCmd: 'npm i -g ctx7' }),
    },
    {
      key: 'api-key', label: 'Context7 API Key', status: 'pass',
      detail: key ? 'Configured.' : 'Optional key is unset.',
    },
  ];
}

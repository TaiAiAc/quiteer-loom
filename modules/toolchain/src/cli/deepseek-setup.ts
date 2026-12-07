import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { atomicJson } from '../../runtime/operation-history.mjs';
import { ShadowWorkspace } from '../workspace/shadow-workspace.js';
import { externalMcpServers } from './external-mcp.js';

export function configureDeepSeek(projectRoot: string, disableFlag?: string, cacheDir?: string, externalMcp: string[] = []) {
  if (!projectRoot.trim() || !fs.statSync(projectRoot).isDirectory()) throw new Error('请选择有效的项目目录。');
  const workspace = new ShadowWorkspace(projectRoot, cacheDir);
  const root = workspace.paths.projectRoot;
  const server = fileURLToPath(new URL('../mcp/server.js', import.meta.url));
  const bundled = fs.existsSync(server);
  const args = [...(bundled ? [server] : []), '--project', root, '--agent', 'deepseek'];
  if (disableFlag) args.push(disableFlag);
  const plugin = {
    id: 'quiteer-loom-project',
    name: '@deepseek-ai/dsh-mcp-client',
    config: {
      serverName: 'loom',
      transport: 'stdio',
      command: bundled ? process.execPath : 'shadow-mcp',
      args,
      cwd: root,
      env: { SHADOW_TOOLCHAIN_CACHE_DIR: path.dirname(workspace.paths.rootDir) },
      toolCallTimeoutMs: 310_000,
    },
  };
  const available = externalMcp.length > 0 ? externalMcpServers() : {};
  const extraPlugins = [...new Set(externalMcp)].map(id => {
    if (!Object.hasOwn(available, id)) throw new Error('找不到外部 MCP 的启动程序：' + id);
    return {
      id: 'quiteer-loom-project-' + id,
      name: plugin.name,
      config: {
        serverName: id,
        transport: plugin.config.transport,
        ...available[id],
        cwd: root,
      },
    };
  });
  // DSH applies the home layer before explicit project overlays. Mask Loom's
  // optional automatic provider in this process so both cannot claim mcp__loom__*.
  const overlay = [{ insert: [plugin, ...extraPlugins] }, { id: 'quiteer-loom', disabled: true }];
  const patchPath = path.join(workspace.paths.configDir, 'deepseek-harness.cordis.yml');
  // JSON is a YAML flow document. Serializing it keeps project paths literal in Cordis.
  const previous = fs.existsSync(patchPath) ? fs.readFileSync(patchPath, 'utf8') : undefined;
  if (previous !== JSON.stringify(overlay) + '\n') {
    if (previous !== undefined) {
      fs.copyFileSync(patchPath, patchPath + '.bak.' + randomUUID(), fs.constants.COPYFILE_EXCL);
    }
    atomicJson(patchPath, overlay);
  }
  const quotedPath = process.platform === 'win32' ? patchPath.replaceAll("'", "''") : patchPath.replaceAll("'", "'\\''");
  return { ok: true, projectRoot: root, written: [patchPath], launchCommand: "dsh web --patch '" + quotedPath + "'" };
}

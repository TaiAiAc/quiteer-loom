import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { AgentCaller, DaemonHealthResult } from '@shadow/protocol';
import { IpcClient, IpcMethodNotFound } from '../ipc/client.js';
import { listConfiguredSources, selectLiveSource, SOURCE_PLUGIN_TIMEOUT_MS, type ConfiguredDataSource } from '../tools/sources-registry.js';
import type { ShadowWorkspace } from '../workspace/shadow-workspace.js';
import { currentTaskVersion } from '../tools/task-packet.js';

type Query = { query: string; question?: string; taskLookup?: boolean; feishuOnly?: boolean; caller: AgentCaller };
export const SOURCE_IPC_TIMEOUT_MS = SOURCE_PLUGIN_TIMEOUT_MS + 5_000;

export async function daemonPath(health: DaemonHealthResult): Promise<string | undefined> {
  if (health.runtimePath) return health.runtimePath;
  if (!Number.isSafeInteger(health.pid) || health.pid < 1) return;
  try {
    if (process.platform === 'linux') {
      return readFileSync(`/proc/${health.pid}/cmdline`, 'utf8').split('\0')
        .find(arg => /[/\\]daemon-cli\.(js|ts)$/.test(arg));
    }
    const run = promisify(execFile);
    const options = { timeout: 2000, windowsHide: true, maxBuffer: 65536 };
    const pid = String(health.pid);
    const { stdout } = process.platform === 'win32'
      ? await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
        `[Console]::OutputEncoding=[Text.Encoding]::UTF8; (Get-CimInstance Win32_Process -Filter "ProcessId = ${pid}").CommandLine`], options)
      : await run('ps', ['-p', pid, '-o', 'args='], options);
    // Disclose only the daemon script, never the complete launch arguments.
    const match = stdout.match(/(?:^|\s)(?:"([^"]*[/\\]daemon-cli\.(?:js|ts))"|([^\s"]*[/\\]daemon-cli\.(?:js|ts)))(?:\s|$)/);
    return match?.[1] ?? match?.[2];
  } catch {
    return undefined;
  }
}

async function upgradeHint(health: DaemonHealthResult) {
  const runtime = await daemonPath(health);
  return `请将 Quiteer Loom 桌面端和 Codex MCP 更新到同一版本，重启当前项目的守护进程并重新连接 Codex。MCP 模块：${fileURLToPath(import.meta.url)}；守护进程 PID ${health.pid}（${runtime || '旧版本未上报路径，可按 PID 查看启动命令'}）；项目：${health.projectRoot}。`;
}

export async function readLiveWithDaemon(client: IpcClient, workspace: ShadowWorkspace, params: Query,
  connectedHealth?: DaemonHealthResult): Promise<{ compactText: string }> {
  // Each IPC call opens a connection. The desktop may replace the daemon during a long-lived MCP session.
  let health = connectedHealth?.ipcMethods?.includes('read_live_source') ? connectedHealth : await client.health();
  const sources = listConfiguredSources(workspace);
  if (sources.some(s => s.kind === 'lanhu') && selectLiveSource(sources, params.query, params).kind === 'lanhu') {
    try { return await client.call('read_lanhu_snapshot', params, SOURCE_IPC_TIMEOUT_MS); }
    catch (error) {
      if (!(error instanceof IpcMethodNotFound)) throw error;
      throw new Error('旧守护进程不支持蓝湖主动拉取间隔。' + await upgradeHint(health));
    }
  }
  if (!health.ipcMethods || health.ipcMethods.includes('read_live_source')) {
    try {
      return await client.call('read_live_source', params, SOURCE_IPC_TIMEOUT_MS);
    } catch (error) {
      if (!(error instanceof IpcMethodNotFound)) throw error;
      health = await client.health();
    }
  }

  try {
    const { sources } = await client.call<{ sources: ConfiguredDataSource[] }>('list_sources', { caller: params.caller });
    const source = selectLiveSource(sources, params.query, params);
    if (source.kind !== 'feishu-table' || source.pluginId !== 'quiteer-plugin-feishu-tables') {
      throw new Error('当前守护进程无法确认这类链接的实时内容。' + await upgradeHint(health));
    }
    const taskId = source.taskId || source.alias.toUpperCase();
    const previousVersion = currentTaskVersion(workspace, taskId);
    const result = await client.call<{
      source?: ConfiguredDataSource;
      pluginStdout?: string;
      packet?: { taskId: string; version: number; compactText: string } | null;
    }>('pull_source', { query: source.alias, caller: params.caller }, SOURCE_IPC_TIMEOUT_MS);
    // v0.3.0 returns the child process's per-call receipt and separately reads the latest
    // packet. A concurrent pull can move that pointer: only return the matching revision.
    const packet = result.packet;
    const batch = result.pluginStdout?.trim().match(/^OK: 已汇总 \d+ 条记录与 \d+ 张去重截图 -> (.+) \[迭代 (.+) · 拉取 r(\d+)\] \(保留 \d+ 次拉取\)$/u);
    if (!batch || !packet || result.source?.alias !== source.alias || result.source.url !== source.url ||
        result.source.pluginId !== source.pluginId || batch[1] !== taskId || batch[2] !== source.releaseVersion ||
        packet.taskId !== taskId || !Number.isSafeInteger(packet.version) || packet.version <= previousVersion ||
        Number(batch[3]) !== packet.version || !packet.compactText) {
      throw new Error('无法核实本次飞书拉取对应的批次，请重试。' + await upgradeHint(health));
    }
    return { compactText: `[本次读取 ${new Date().toISOString()} · ${source.alias}]\n${packet.compactText}` };
  } catch (error) {
    if (error instanceof IpcMethodNotFound) throw new Error(await upgradeHint(health));
    throw error;
  }
}

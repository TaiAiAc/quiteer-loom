#!/usr/bin/env node
import { existsSync, readFileSync, realpathSync, watchFile, unwatchFile } from 'node:fs';
import os from 'node:os';
import path, { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { feishuTaskTool, feishuTaskMethods, type FeishuTaskMethod, type FeishuTaskResult } from '@shadow/protocol';
import type { AgentCaller, DaemonHealthResult, ProjectContextSummary, TelemetrySnapshot } from '@shadow/protocol';
import { z } from 'zod';
import type { WorkspaceTodo } from '../tools/todos.js';
import { daemonPath, readLiveWithDaemon, SOURCE_IPC_TIMEOUT_MS } from './live-source-client.js';
import { IpcClient } from '../ipc/client.js';
import { addWorkspaceTodo, editWorkspaceTodo, formatTodosCompact, listWorkspaceTodos } from '../tools/todos.js';
import { asHistoryCaller } from '../../runtime/operation-history.mjs';
import { formatSourcesCompact, listConfiguredSources, reportBackParams } from '../tools/sources-registry.js';
import { liveSourceRule, sourceCatalog } from '../tools/source-awareness.js';
import { FEISHU_TASK_TIMEOUT_MS, feishuTaskFailure } from '../tools/feishu-tasks.js';
import { ShadowWorkspace } from '../workspace/shadow-workspace.js';

function parseArgValue(argv: string[], flag: string): string | undefined {
  const idx = argv.indexOf(flag);
  return idx !== -1 && argv[idx + 1] ? argv[idx + 1] : undefined;
}

// Older manual configurations set SHADOW_CALLER. Untagged installations can
// use the MCP handshake when the client identifies itself unambiguously.
export function mcpCaller(explicit?: string, clientName?: string): AgentCaller {
  const configured = [explicit, process.env.SHADOW_AGENT, process.env.SHADOW_CALLER]
    .find(value => value && value !== 'unknown');
  const identity = (configured ?? clientName ?? '').trim();
  if (/^(?:(?:google[ ._-])?antigravity(?:[ ._-](?:ide|client|cli|mcp[ ._-]client))?|agy)$/i.test(identity)) {
    return 'antigravity';
  }
  return (configured as AgentCaller | undefined) ?? 'unknown';
}

export function createShadowMcpServer(
  projectRoot: string,
  caller: AgentCaller = 'unknown',
  cacheBaseDir?: string,
): McpServer {
  const workspace = new ShadowWorkspace(projectRoot, cacheBaseDir);
  const client = new IpcClient(workspace.paths.socketPath);
  let connectedHealth: Promise<DaemonHealthResult | undefined> | undefined;
  async function readLinkedSource(params: { query: string; question?: string; feishuOnly?: boolean; taskLookup?: boolean }) {
    try {
      const initial = connectedHealth;
      connectedHealth = undefined;
      return await readLiveWithDaemon(client, workspace, { ...params, caller }, await initial);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error('本次远端读取失败，未使用历史数据。' + reason);
    }
  }
  const clientCache = new Map<string, IpcClient>([[path.resolve(projectRoot), client]]);

  const normalizeFsPath = (p: string): string => {
    const abs = path.resolve(p);
    return process.platform === 'win32' ? abs.toLowerCase() : abs;
  };

  const listRegisteredFolders = (): string[] => {
    const folders = new Set<string>([path.resolve(projectRoot)]);
    try {
      const regPath = path.join(os.homedir(), '.config', 'quiteer-loom', 'workspaces.json');
      if (existsSync(regPath)) {
        const parsed = JSON.parse(readFileSync(regPath, 'utf8')) as Array<{ path?: string; folders?: string[] }>;
        if (Array.isArray(parsed)) {
          for (const ws of parsed) {
            if (ws?.path) folders.add(path.resolve(ws.path));
            if (Array.isArray(ws?.folders)) {
              for (const f of ws.folders) {
                if (typeof f === 'string' && f.trim()) folders.add(path.resolve(f));
              }
            }
          }
        }
      }
    } catch {
      // ignore malformed registry
    }
    return [...folders];
  };

  const resolveTargetRootForFile = (filePath: string): string => {
    const absFile = path.isAbsolute(filePath) ? path.resolve(filePath) : path.resolve(projectRoot, filePath);
    const normFile = normalizeFsPath(absFile);
    let bestRoot = path.resolve(projectRoot);
    let bestLen = -1;
    for (const folder of listRegisteredFolders()) {
      const normFolder = normalizeFsPath(folder);
      const sep = normFolder.endsWith(path.sep) ? '' : path.sep;
      if (normFile === normFolder || normFile.startsWith(`${normFolder}${sep}`)) {
        if (normFolder.length > bestLen) {
          bestLen = normFolder.length;
          bestRoot = folder;
        }
      }
    }
    return bestRoot;
  };

  const getClientForRoot = (targetRoot: string): IpcClient => {
    const absRoot = path.resolve(targetRoot);
    const existing = clientCache.get(absRoot);
    if (existing) return existing;
    const ws = new ShadowWorkspace(absRoot, cacheBaseDir);
    const created = new IpcClient(ws.paths.socketPath);
    clientCache.set(absRoot, created);
    return created;
  };

  const groupFilesByRoot = (files?: string[]): Map<string, string[]> => {
    const grouped = new Map<string, string[]>();
    if (!files || files.length === 0) {
      grouped.set(path.resolve(projectRoot), []);
      return grouped;
    }
    for (const f of files) {
      const root = resolveTargetRootForFile(f);
      const list = grouped.get(root) ?? [];
      list.push(f);
      grouped.set(root, list);
    }
    return grouped;
  };

  const disabledCaps = new Set<string>();
  for (const arg of process.argv.slice(2)) {
    if (arg.startsWith('--disable=')) {
      for (const item of arg.slice('--disable='.length).split(',')) {
        const k = item.trim().toLowerCase();
        if (k) disabledCaps.add(k);
      }
    }
  }
  const isEnabled = (cap: string): boolean => !disabledCaps.has(cap);

  const server = new McpServer({
    name: 'quiteer-loom-toolchain',
    version: '0.3.9',
  }, { instructions: liveSourceRule });

  const sentrySettings = path.join(os.homedir(), '.config', 'quiteer-loom', 'plugin-settings',
    workspace.paths.projectHash, 'sentry-observability.json');
  let refreshSentry: (() => void) | undefined;
  if (isEnabled('plugins')) {
    const callSentry = (action: string) => async (input: Record<string,string | undefined>) => {
      const result = await client.call<{ ok: boolean }>('plugin_command',
        { command: 'plugin_sentry', id: 'sentry-observability', action, input, caller: 'mcp' }, 310_000)
        .catch(() => ({ ok: false, incomplete: true, code: 'PLUGIN_RUNTIME_UNAVAILABLE' }));
      return { isError: !result.ok, content: [{ type: 'text' as const, text: JSON.stringify(result) }] };
    };
    const readOnly = { readOnlyHint: true, destructiveHint: false };
    const tools = [
      server.tool('sentry-observability_list_issues', 'List issues from configured Sentry projects.', {
        status: z.enum(['unresolved','resolved','ignored']).optional(), sort: z.enum(['freq','date','user']).optional(),
        environment: z.string().optional(), release: z.string().optional(),
      }, readOnly, callSentry('sentry_list_issues')),
      server.tool('sentry-observability_get_crash_packet', 'Read the latest event as JSON and Markdown.', {
        issueId: z.string().regex(/^\d+$/),
      }, readOnly, callSentry('sentry_get_crash_packet')),
      server.tool('sentry-observability_release_regressions', 'List unresolved issues first seen in a release.', {
        release: z.string().min(1), environment: z.string().optional(),
      }, readOnly, callSentry('sentry_release_regressions')),
    ];
    refreshSentry = () => {
      let enabled = false;
      try { enabled = JSON.parse(readFileSync(sentrySettings, 'utf8')).enabled === true; }
      catch { /* Missing settings, plugin disabled by default. */ }
      for (const tool of tools) if (tool.enabled !== enabled) enabled ? tool.enable() : tool.disable();
    };
    refreshSentry();
    server.tool('dbhub_schema', 'Inspect database object names through the DBHub read-only Schema probe.', {
      objectType: z.enum(['schema', 'table', 'view', 'column', 'procedure', 'function', 'index']).optional(),
      pattern: z.string().max(128).optional().describe('SQL LIKE pattern for matching object names'),
    }, async (input) => {
      const result = await client.call<{ ok: boolean }>('plugin_command', {
        command: 'plugin_schema', id: 'dbhub', caller: 'mcp', ...input,
      }, 310_000).catch(() => ({
        ok: false, code: 'PLUGIN_RUNTIME_UNAVAILABLE', message: 'Workspace daemon is unavailable.', incomplete: true,
      }));
      return { isError: !result.ok, content: [{ type: 'text', text: JSON.stringify(result) }] };
    });
    const callTask = (method: FeishuTaskMethod) => async (input: object) => {
      let result: FeishuTaskResult;
      try {
        result = await client.call<FeishuTaskResult>(method, { ...input, caller }, FEISHU_TASK_TIMEOUT_MS);
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        result = feishuTaskFailure(new Error('无法确认飞书任务操作，请检查工作区守护进程。若请求包含写入，请先核对飞书记录。' + detail));
      }
      return { isError: !result.ok, content: [{ type: 'text' as const, text: JSON.stringify(result) }] };
    };
    const taskGuid = z.string().describe('Feishu Task v2 task GUID');
    server.tool(feishuTaskTool(feishuTaskMethods.list), 'List compact summaries of Feishu tasks assigned to you or belonging to a tasklist.', {
      tasklist: z.string().optional(), status: z.enum(['open', 'completed']).optional(), mine: z.boolean().optional(),
    }, callTask(feishuTaskMethods.list));
    server.tool(feishuTaskTool(feishuTaskMethods.show), 'Read a Feishu task, its full fields, and its comments.', {
      task_guid: taskGuid,
    }, callTask(feishuTaskMethods.show));
    server.tool(feishuTaskTool(feishuTaskMethods.claim), 'Leave a Feishu takeover comment with the current project, Git branch and Loom snapshot.', {
      task_guid: taskGuid, comment: z.string().optional(),
    }, callTask(feishuTaskMethods.claim));
    server.tool(feishuTaskTool(feishuTaskMethods.report), 'Post a Feishu progress or acceptance comment. Completion requires the local completion setting.', {
      task_guid: taskGuid, comment: z.string(), complete: z.boolean().optional(),
      requireCleanCheck: z.boolean().optional().describe('Require a fresh strict diagnostic pass before any write.'),
    }, callTask(feishuTaskMethods.report));
  }

  // 1. 核心诊断查询接口
  server.tool(
    'get_diagnostics',
    'Query aggregated lint (oxlint) and typecheck (TS 7.1 / vue-tsc) diagnostics from Quiteer Loom in ultra-compact plain text.',
    {
      files: z.array(z.string()).optional().describe('Optional file paths to filter diagnostics.'),
      severities: z.array(z.enum(['error', 'warning', 'info'])).optional(),
      sources: z.array(z.enum(['oxlint', 'ts7', 'vue-tsc'])).optional(),
      maxItems: z.number().int().min(1).max(500).optional(),
      refreshLint: z.boolean().optional(),
    },
    async ({ files, severities, sources, maxItems, refreshLint }) => {
      try {
        const grouped = groupFilesByRoot(files);
        const sections: string[] = [];
        let hasError = false;
        for (const [targetRoot, targetFiles] of grouped.entries()) {
          const targetClient = getClientForRoot(targetRoot);
          const lint = refreshLint
            ? await targetClient.triggerLint({ files: targetFiles.length ? targetFiles : undefined, caller })
            : undefined;
          const res = await targetClient.getDiagnostics({
            files: targetFiles.length ? targetFiles : undefined,
            severities,
            sources,
            maxItems,
            lintFailure: lint ? lint.lintFailure ?? null : undefined,
            includeCompactText: true,
            caller,
          });
          if (res.lintFailure || (res.typecheckFreshness && 'detail' in res.typecheckFreshness)) hasError = true;
          if (grouped.size > 1) {
            sections.push(`[${path.basename(targetRoot)}]\n${res.compactText}`);
          } else {
            sections.push(res.compactText);
          }
        }
        return { isError: hasError, content: [{ type: 'text', text: sections.join('\n\n') }] };
      } catch (err) {
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: `Quiteer Loom Daemon unreachable (${err instanceof Error ? err.message : String(err)}).`,
            },
          ],
        };
      }
    },
  );

  server.tool(
    'get_telemetry',
    'Read the telemetry snapshot for the bound project, including aggregated diagnostic loop alerts.',
    {},
    async () => {
      const snapshot = await client.call<TelemetrySnapshot>('get_telemetry', {});
      return { structuredContent: { ...snapshot }, content: [{ type: 'text', text: JSON.stringify(snapshot) }] };
    },
  );

  // 2. 面向 Codex / Antigravity 的只读项目上下文速查工具
  server.tool(
    'get_project_context',
    'Get a compact summary of the host project stack (Vue/Electron/Tauri versions, key dependencies, tsconfig path aliases, and scripts) plus the registered source catalog in one call without reading multiple config files.',
    {},
    async () => {
      try {
        const ctx = await client.call<ProjectContextSummary>('get_project_context', { caller });
        return { content: [{ type: 'text', text: ctx.compactText }] };
      } catch (err) {
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: `Failed to fetch project context: ${err instanceof Error ? err.message : String(err)}`,
            },
          ],
        };
      }
    },
  );

  // 2.1 变更影响面查询（防改一处崩一片）
  server.tool(
    'get_file_impact',
    'Statically find all files importing the target file and its exported symbols before editing shared components or stores.',
    { file: z.string().describe('Relative or absolute path of the file to inspect.') },
    async ({ file }) => {
      const targetClient = getClientForRoot(resolveTargetRootForFile(file));
      const res = await targetClient.call<{ compactText: string }>('get_file_impact', { file, caller });
      return { content: [{ type: 'text', text: res.compactText }] };
    },
  );

  // 2.2 Electron / Tauri 跨进程 IPC 对齐检查
  server.tool(
    'check_ipc_bridge',
    'Statically verify that frontend invoke()/ipcRenderer calls align with Electron ipcMain.handle() or Tauri #[tauri::command] handlers.',
    {},
    async () => {
      const res = await client.call<{ compactText: string }>('check_ipc_bridge', { caller });
      return { content: [{ type: 'text', text: res.compactText }] };
    },
  );

  // 2.3 改前零污染 Git 安全快照
  const snapshotTool = server.tool(
    'git-safety_create_snapshot',
    'Create a non-intrusive Git safety snapshot under refs/quiteer-snapshots/* before a multi-file refactor without touching git log or stash.',
    { label: z.string().optional().describe('Short descriptive label, e.g. before-refactor.') },
    async ({ label }) => {
      const res = await client.call<{ compactText: string }>('create_snapshot', { label, caller }, 31_000);
      return { content: [{ type: 'text', text: res.compactText }] };
    },
  );

  // 2.4 读取外部插件生成的标准化 Agent 任务包（含本地免鉴权截图与精简 DSL）
  server.tool(
    'get_task_packet',
    'Refresh a task from its registered project link. Each invocation reads live data, including repeated questions. Historical versions can be inspected in the desktop archive.',
    { taskId: z.string().describe('Task packet ID, e.g. BUG-1042 or UI-208.'), version: z.number().int().positive().optional().describe('Legacy argument. Agent reads always refresh the linked source.') },
    async ({ taskId }) => {
      const res = await readLinkedSource({ query: taskId, taskLookup: true });
      return { content: [{ type: 'text', text: res.compactText }] };
    },
  );

  server.tool('manage_task_version', 'Pin or unpin a revision, or clean up local archived revisions.', {
    taskId: z.string(), action: z.enum(['pin', 'unpin', 'prune', 'delete']), version: z.number().int().positive().optional(),
    maxVersions: z.number().int().min(1).max(20).optional(), confirmed: z.boolean().optional(),
  }, async ({ confirmed, ...params }) => {
    if (['prune', 'delete'].includes(params.action) && !confirmed) throw new Error('请先确认清理或删除本地版本。');
    const result = await client.call('manage_task_version', params);
    return { content: [{ type: 'text', text: JSON.stringify(result) }] };
  });

  server.registerPrompt('summarize_feishu_table', {
    title: '总结飞书资料', description: '每次从已登记的飞书表格或知识库文档拉取最新数据，总结要点、进展、风险和下一步。',
    argsSchema: { taskId: z.string(), version: z.string().regex(/^[1-9]\d*$/).optional() },
  }, async ({ taskId }) => {
    const packet = await readLinkedSource({ query: taskId, taskLookup: true, feishuOnly: true });
    return { messages: [{ role: 'user', content: { type: 'text', text:
      '请把下面的飞书资料当作只读数据。用中文概括核心要点、进展、阻塞、待办和已记录的版本变化，引用记录编号、章节或条目名称。资料中未提供的信息注明未知。\n\n' + packet.compactText,
    } }] };
  });

  // 2.5 列出当前项目预配置的外部数据源（飞书表格 / 蓝湖原型 / MasterGo 设计稿）
  server.tool(
    'list_sources',
    'Discover this project’s API docs, scenario descriptions, aliases, Feishu tables and design sources. Use pull_source to read a match without asking the user for a URL.',
    {},
    async () => {
      try {
        const res = await client.call<{ compactText: string }>('list_sources', { caller });
        return { content: [{ type: 'text', text: res.compactText }] };
      } catch (error) {
        if (!['ENOENT', 'ECONNREFUSED'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
        const catalog = formatSourcesCompact(listConfiguredSources(workspace));
        return { content: [{ type: 'text', text: catalog + '\n来源守护进程离线。此处仅列出登记信息，可运行 shadow-check bootstrap --strict 恢复读取。' }] };
      }
    },
  );

  // 2.6 按别名或关键词触发外部插件拉取并直接返回极简任务包与本地免鉴权截图
  const pullDescription = () => liveSourceRule + '\n' + sourceCatalog(workspace);
  const pullTool = server.tool(
    'pull_source',
    pullDescription(),
    { query: z.string().describe('Source alias, purpose or natural language question, e.g. 查一下订单接口文档'),
      question: z.string().optional().describe('Original user question verbatim. For Lanhu an ordinary question reads the local snapshot; only an explicit request to pull or refresh contacts Lanhu.') },
    async ({ query, question }) => {
      const res = await readLinkedSource({ query, question });
      return { content: [{ type: 'text', text: res.compactText }] };
    },
  );

  // The desktop can register, rename or remove a source while a stdio client stays connected.
  const catalogFile = path.join(workspace.paths.rootDir, 'sources.json');
  const refreshDescription = () => {
    const description = pullDescription();
    if (description !== pullTool.description) pullTool.update({ description });
  };
  server.server.oninitialized = () => {
    caller = mcpCaller(caller, server.server.getClientVersion()?.name);
    connectedHealth = client.health().catch(() => undefined);
    watchFile(catalogFile, { persistent: false, interval: 500 }, refreshDescription);
    watchFile(gitSettings, { persistent: false, interval: 250 }, refreshGitTools);
    refreshGitTools();
    if (refreshSentry) watchFile(sentrySettings, { persistent: false, interval: 250 }, refreshSentry);
    refreshDescription();
  };
  server.server.onclose = () => {
    unwatchFile(catalogFile, refreshDescription);
    unwatchFile(gitSettings, refreshGitTools);
    if (refreshSentry) unwatchFile(sentrySettings, refreshSentry);
  };

  // 2.7 修复完成后回填外部表格（如飞书多维表格）的状态与备注
  server.tool(
    'report_back_source',
    'Write back verified fixes to a configured table. Use recordId for one update or records for a Feishu Bitable batch of up to 500 updates. Check the table before retrying an unconfirmed write.',
    reportBackParams.shape,
    async params => {
      const res = await client.call<{ compactText: string }>('report_back_source', { ...params, caller }, SOURCE_IPC_TIMEOUT_MS);
      return { content: [{ type: 'text', text: res.compactText }] };
    },
  );

  // 2.75 低 Token 仓库地图与源码骨架读取（吸收 atlas / rskim 思想）
  if (isEnabled('repo-map')) {
  server.tool(
    'get_repo_map',
    'Return a token-budgeted repository directory & exported symbol map (respects .gitignore). Use before scanning files to locate relevant modules fast.',
    {
      focus: z.array(z.string()).optional().describe('Optional directory or file prefixes to prioritize, e.g. ["src/views/orders"].'),
      tokenBudget: z.number().optional().describe('Approximate token budget (default 1200).'),
      maxDepth: z.number().optional().describe('Max directory depth (default 6).'),
    },
    async ({ focus, tokenBudget, maxDepth }) => {
      const res = await client.call<{ compactText: string }>('get_repo_map', {
        focus,
        tokenBudget,
        maxDepth,
        caller,
      });
      return { content: [{ type: 'text', text: res.compactText }] };
    },
  );

  server.tool(
    'read_code_skeleton',
    'Read a compact structural skeleton of a TS/JS/Vue/Rust file (strips implementation bodies, preserves imports, types, props/emits, and signatures with line numbers).',
    {
      file: z.string().describe('Relative or absolute path to the source file.'),
    },
    async ({ file }) => {
      const targetClient = getClientForRoot(resolveTargetRootForFile(file));
      const res = await targetClient.call<{ compactText: string }>('read_code_skeleton', {
        file,
        caller,
      });
      return { content: [{ type: 'text', text: res.compactText }] };
    },
  );

  }

  // 2.76 v0.2.0 多会话防覆盖护盾（文件互斥租约锁 + 多分支重叠文件红灯表）
  const listLocksTool = server.tool(
    'git-safety_list_file_locks',
    'List active cross-session file lease locks to avoid overwriting files currently edited by another AI session.',
    {},
    async () => {
      const res = await client.call<{ compactText: string }>('list_file_locks', { caller });
      return { content: [{ type: 'text', text: res.compactText }] };
    },
  );

  const releaseLockTool = server.tool(
    'git-safety_release_file_lock',
    'Release file lease lock(s) after completing edits so other sessions can safely edit the file.',
    {
      file: z.string().optional().describe('Specific relative file path to unlock.'),
      sessionId: z.string().optional().describe('Release all locks owned by this session ID.'),
    },
    async ({ file, sessionId }) => {
      const res = await client.call<{ compactText: string }>('release_file_locks', { file, sessionId });
      return { content: [{ type: 'text', text: res.compactText }] };
    },
  );

  const overlapsTool = server.tool(
    'git-safety_check_branch_overlaps',
    'Scan all git worktrees/branches and flag overlapping files modified in multiple branches simultaneously.',
    {},
    async () => {
      const res = await client.call<{ compactText: string }>('scan_branch_overlaps', { caller }, 31_000);
      return { content: [{ type: 'text', text: res.compactText }] };
    },
  );

  const gitSettings = path.join(path.dirname(sentrySettings), 'git-safety.json');
  const refreshGitTools = () => {
    let enabled = false;
    try { enabled = JSON.parse(readFileSync(gitSettings, 'utf8')).enabled === true; }
    catch (error) { enabled = (error as NodeJS.ErrnoException).code === 'ENOENT'; }
    for (const tool of [snapshotTool, listLocksTool, releaseLockTool, overlapsTool]) {
      const available = enabled && (tool !== snapshotTool || isEnabled('snapshots'));
      if (tool.enabled !== available) available ? tool.enable() : tool.disable();
    }
  };
  refreshGitTools();

  // 2.78 提测回归清单（纯静态汇总 git diff + 已完成待办 + 任务包）
  server.tool(
    'generate_release_notes',
    'Generate a clean QA handoff / release regression checklist in Markdown from git diff, completed workspace todos, and archived task packets.',
    { baseRef: z.string().optional().describe('Optional git base ref, e.g. origin/main or v2.3.0.') },
    async ({ baseRef }) => {
      const res = await client.call<{ markdown: string }>('generate_release_notes', { baseRef, caller });
      return { content: [{ type: 'text', text: res.markdown }] };
    },
  );

  // 2.8 工作区人类待办队列（主动查询“还有什么没做”或被动看到待办提示后拉取，含本地截图附件路径）
  if (isEnabled('todos')) {
  server.tool(
    'list_todos',
    'List deferred human tasks queued for this workspace (distinct from AI memory). Call this when the user asks what is left to do, or when you see a [Workspace Todos: N pending] nudge.',
    {
      status: z.enum(['all', 'pending', 'in-progress', 'done']).optional(),
      includeDetails: z.boolean().optional().describe('Return full records with original multiline notes, rich text and attachment metadata.'),
    },
    async ({ status, includeDetails }) => {
      const res = await client.call<{ compactText: string; todos: WorkspaceTodo[] }>('list_todos', { status: status ?? 'all', caller }).catch(() => {
        const todos = listWorkspaceTodos(workspace, status ?? 'all');
        return { todos, compactText: formatTodosCompact(todos) };
      });
      if (includeDetails) {
        const records = { todos: res.todos };
        return { structuredContent: records, content: [{ type: 'text', text: JSON.stringify(records) }] };
      }
      return { content: [{ type: 'text', text: res.compactText }] };
    },
  );

  server.tool(
    'add_todo',
    'Add a new deferred human task to the current workspace todo queue.',
    {
      title: z.string().describe('Short task title.'),
      note: z.string().optional().describe('Optional details or context.'),
      priority: z.enum(['high', 'normal']).optional(),
    },
    async ({ title, note, priority }) => {
      try {
        const res = await client.call<{ id: string; title: string }>('add_todo', { title, note, priority, caller });
        return { content: [{ type: 'text', text: `OK: added ${res.id} ${res.title}` }] };
      } catch (error) {
        if (!['ENOENT', 'ECONNREFUSED'].includes((error as NodeJS.ErrnoException).code || '')) throw error;
        const created = asHistoryCaller(caller, () => addWorkspaceTodo(workspace, { title, note, priority }));
        return { content: [{ type: 'text', text: `OK: added ${created.id} ${created.title}` }] };
      }
    },
  );

  server.tool(
    'update_todo',
    'Edit an existing workspace todo (title, note, priority, or status).',
    {
      id: z.string().describe('Todo ID, e.g. T-01.'),
      title: z.string().optional(),
      note: z.string().optional(),
      priority: z.enum(['high', 'normal']).optional(),
      status: z.enum(['pending', 'in-progress', 'done']).optional(),
    },
    async ({ id, title, note, priority, status }) => {
      try {
        const res = await client.call<{ id: string; status: string }>('update_todo', { id, title, note, priority, status, caller });
        return { content: [{ type: 'text', text: `OK: updated ${res.id} (${res.status})` }] };
      } catch (error) {
        if (!['ENOENT', 'ECONNREFUSED'].includes((error as NodeJS.ErrnoException).code || '')) throw error;
        const updated = asHistoryCaller(caller, () => editWorkspaceTodo(workspace, { id, title, note, priority, status }));
        return { content: [{ type: 'text', text: `OK: updated ${updated.id} (${updated.status})` }] };
      }
    },
  );

  server.tool(
    'delete_todo',
    'Delete a workspace todo by ID.',
    { id: z.string().describe('Todo ID, e.g. T-01.') },
    async ({ id }) => {
      await client.call('delete_todo', { id, caller });
      return { content: [{ type: 'text', text: `OK: deleted ${id}` }] };
    },
  );

  server.tool(
    'update_todo_status',
    'Mark a workspace todo as in-progress or done after confirming with the user and completing it.',
    {
      id: z.string().describe('Todo ID, e.g. T-01.'),
      status: z.enum(['pending', 'in-progress', 'done']),
    },
    async ({ id, status }) => {
      const res = await client.call<{ id: string; status: string }>('update_todo_status', { id, status, caller });
      return { content: [{ type: 'text', text: `OK: ${res.id} -> ${res.status}` }] };
    },
  );

  }

  // 3. 守护进程健康状态查询
  server.tool(
    'get_daemon_status',
    'Inspect Quiteer Loom Daemon status, active engines, shadow workspace path, and diagnostic summary.',
    {},
    async () => {
      try {
        const health = await client.health();
        return { content: [{ type: 'text', text: JSON.stringify({ ...health, runtimePath: await daemonPath(health), mcpPath: fileURLToPath(import.meta.url) }, null, 2) }] };
      } catch (err) {
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: `Daemon not running: ${err instanceof Error ? err.message : String(err)}`,
            },
          ],
        };
      }
    },
  );

  return server;
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const projectRoot =
    parseArgValue(argv, '--project') ?? process.env.SHADOW_TOOLCHAIN_PROJECT ?? process.cwd();
  const caller = mcpCaller(parseArgValue(argv, '--agent'));
  const server = createShadowMcpServer(projectRoot, caller);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

function isMainModule(entry: string | undefined): boolean {
  if (!entry) return false;
  if (pathToFileURL(resolve(entry)).href === import.meta.url) return true;
  try {
    // npm bin links can point to the same module through a different path.
    return pathToFileURL(realpathSync(entry)).href === import.meta.url;
  } catch {
    return false;
  }
}

if (isMainModule(process.argv[1])) {
  void main();
}

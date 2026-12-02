#!/usr/bin/env node
import { existsSync, readFileSync, realpathSync, watchFile, unwatchFile } from 'node:fs';
import os from 'node:os';
import path, { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { AgentCaller, ProjectContextSummary } from '@shadow/protocol';
import { z } from 'zod';
import type { WorkspaceTodo } from '../tools/todos.js';
import { IpcClient } from '../ipc/client.js';
import { runOxfmt } from '../engines/oxfmt-engine.js';
import { addWorkspaceTodo, editWorkspaceTodo, formatTodosCompact, listWorkspaceTodos } from '../tools/todos.js';
import { asHistoryCaller } from '../../runtime/operation-history.mjs';
import { formatSourcesCompact, listConfiguredSources } from '../tools/sources-registry.js';
import { liveSourceRule, sourceCatalog } from '../tools/source-awareness.js';
import { ShadowWorkspace } from '../workspace/shadow-workspace.js';

function parseArgValue(argv: string[], flag: string): string | undefined {
  const idx = argv.indexOf(flag);
  return idx !== -1 && argv[idx + 1] ? argv[idx + 1] : undefined;
}

export function createShadowMcpServer(
  projectRoot: string,
  caller: AgentCaller = 'unknown',
  cacheBaseDir?: string,
): McpServer {
  const workspace = new ShadowWorkspace(projectRoot, cacheBaseDir);
  const client = new IpcClient(workspace.paths.socketPath);
  async function readLinkedSource(params: { query: string; question?: string; feishuOnly?: boolean; taskLookup?: boolean }) {
    try {
      return await client.call<{ compactText: string }>('read_live_source', { ...params, caller }, 305_000);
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
    version: '0.3.0',
  }, { instructions: liveSourceRule });

  // 1. 核心诊断查询接口
  server.tool(
    'get_diagnostics',
    'Query aggregated lint (oxlint) and typecheck (TS 7.1 / vue-tsc) diagnostics from Quiteer Loom in ultra-compact plain text.',
    {
      files: z.array(z.string()).optional().describe('Optional file paths to filter diagnostics.'),
      severities: z.array(z.enum(['error', 'warning', 'info'])).optional(),
      sources: z.array(z.enum(['oxlint', 'oxfmt', 'ts7', 'vue-tsc'])).optional(),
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
          if (res.lintFailure) hasError = true;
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

  // 1b. 超快代码格式化 / 格式检查（oxfmt）
  server.tool(
    'format_files',
    'Format or check formatting for specified files (or project) using ultra-fast oxfmt. Set write=true to format in place, or write=false to check formatting.',
    {
      files: z.array(z.string()).optional().describe('Optional file paths to format or check.'),
      write: z.boolean().optional().describe('Write formatted output in place (default: true).'),
    },
    async ({ files, write }) => {
      const grouped = groupFilesByRoot(files);
      const outputs: string[] = [];
      let hasError = false;
      for (const [targetRoot, targetFiles] of grouped.entries()) {
        const targetClient = getClientForRoot(targetRoot);
        try {
          const res = await targetClient.call<{ ok: boolean; write: boolean; unformattedFiles: string[]; durationMs: number; output: string; error?: string }>(
            'format_files',
            { files: targetFiles, write: write ?? true, caller },
          );
          if (res.error) hasError = true;
          outputs.push(res.error || res.output);
        } catch {
          const res = await runOxfmt(targetRoot, targetFiles, { write: write ?? true });
          if (res.error) hasError = true;
          outputs.push(res.error || res.output);
        }
      }
      return { isError: hasError, content: [{ type: 'text', text: outputs.join('\n') }] };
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
  server.tool(
    'create_snapshot',
    'Create a non-intrusive Git safety snapshot under refs/quiteer-snapshots/* before a multi-file refactor without touching git log or stash.',
    { label: z.string().optional().describe('Short descriptive label, e.g. before-refactor.') },
    async ({ label }) => {
      const res = await client.call<{ compactText: string }>('create_snapshot', { label, caller });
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
    title: '总结飞书表格', description: '每次从已登记的飞书表格拉取最新数据，总结进展、风险和下一步。',
    argsSchema: { taskId: z.string(), version: z.string().regex(/^[1-9]\d*$/).optional() },
  }, async ({ taskId }) => {
    const packet = await readLinkedSource({ query: taskId, taskLookup: true, feishuOnly: true });
    return { messages: [{ role: 'user', content: { type: 'text', text:
      '请把下面的飞书表格当作只读数据。用中文概括进展、阻塞、待办和已记录的版本变化，引用记录编号或条目名称。表中未提供的信息注明未知。\n\n' + packet.compactText,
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
      question: z.string().optional().describe('Original question to locate a section or API operation when query is an alias.') },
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
    watchFile(catalogFile, { persistent: false, interval: 500 }, refreshDescription);
    refreshDescription();
  };
  server.server.onclose = () => unwatchFile(catalogFile, refreshDescription);

  // 2.7 修复完成后回填外部表格（如飞书多维表格）的状态与备注
  server.tool(
    'report_back_source',
    'Write back fix status and remarks to a pre-configured external table (e.g. Feishu Bitable) by record_id after verification passes.',
    {
      query: z.string().describe('Configured source alias or keyword (e.g. feishu-bugs, 飞书).'),
      recordId: z.string().describe('Target record_id from the pulled task packet.'),
      status: z.string().optional().describe('New status value, e.g. 待验证 / 已修复.'),
      note: z.string().optional().describe('Short fix summary or remarks.'),
      statusField: z.string().optional().describe('Optional custom status column name (default: 状态).'),
      noteField: z.string().optional().describe('Optional custom note column name (default: 备注).'),
    },
    async ({ query, recordId, status, note, statusField, noteField }) => {
      const res = await client.call<{ compactText: string }>('report_back_source', {
        query,
        recordId,
        status,
        note,
        statusField,
        noteField,
        caller,
      });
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
  server.tool(
    'list_file_locks',
    'List active cross-session file lease locks to avoid overwriting files currently edited by another AI session.',
    {},
    async () => {
      const res = await client.call<{ compactText: string }>('list_file_locks', { caller });
      return { content: [{ type: 'text', text: res.compactText }] };
    },
  );

  server.tool(
    'release_file_lock',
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

  server.tool(
    'check_branch_overlaps',
    'Scan all git worktrees/branches and flag overlapping files modified in multiple branches simultaneously.',
    {},
    async () => {
      const res = await client.call<{ compactText: string }>('scan_branch_overlaps', { caller });
      return { content: [{ type: 'text', text: res.compactText }] };
    },
  );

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
        return { content: [{ type: 'text', text: JSON.stringify(health, null, 2) }] };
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

  server.tool(
    'run_shadow_build',
    'Run an isolated shadow build into the shadow cache directory (Phase 2).',
    { mode: z.string().optional() },
    async ({ mode }) => {
      const res = await client.call('run_shadow_build', { mode, caller }, 310_000);
      return { content: [{ type: 'text', text: JSON.stringify(res, null, 2) }] };
    },
  );

  for (const [method, description] of [
    ['start_shadow_dev', 'Start the isolated project development server and return its loopback URL.'],
    ['stop_shadow_dev', 'Stop the development server and its child processes.'],
  ] as const) {
    server.tool(method, description, {}, async () => {
      const result = await client.call(method, { caller }, 70_000);
      return { content: [{ type: 'text', text: JSON.stringify(result) }] };
    });
  }

  server.tool(
    'get_runtime_logs',
    'Retrieve clean error and crash stacks from the isolated Shadow Dev ring buffer (Phase 3).',
    { lines: z.number().int().min(1).max(500).optional() },
    async ({ lines }) => {
      const res = await client.call('get_runtime_logs', { lines, caller });
      return { content: [{ type: 'text', text: JSON.stringify(res, null, 2) }] };
    },
  );

  return server;
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const projectRoot =
    parseArgValue(argv, '--project') ?? process.env.SHADOW_TOOLCHAIN_PROJECT ?? process.cwd();
  const caller =
    (parseArgValue(argv, '--agent') as AgentCaller | undefined) ??
    (process.env.SHADOW_AGENT as AgentCaller | undefined) ??
    'unknown';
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

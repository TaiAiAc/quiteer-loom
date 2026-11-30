#!/usr/bin/env node
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { IpcClient } from '../ipc/client.js';
import { ShadowWorkspace } from '../workspace/shadow-workspace.js';

export interface HookCheckOptions {
  projectRoot: string;
  cacheDir?: string;
  files: string[];
  freshLint: boolean;
  strict: boolean;
  errorExitCode: number;
  json: boolean;
}

/**
 * 解析 Claude Code / Cursor Post-Edit Hook 通过 stdin 传入的 JSON 载荷，
 * 提取被修改的文件路径（兼容 tool_input.file_path / tool_input.path / file_path）。
 */
export function extractFilesFromHookPayload(rawStdin: string): string[] {
  const trimmed = rawStdin.trim();
  if (!trimmed) return [];

  try {
    const payload = JSON.parse(trimmed) as {
      file_path?: string;
      path?: string;
      files?: string[];
      tool_input?: {
        file_path?: string;
        path?: string;
        target_file?: string;
      };
    };

    const candidates = [
      payload.file_path,
      payload.path,
      payload.tool_input?.file_path,
      payload.tool_input?.path,
      payload.tool_input?.target_file,
      ...(Array.isArray(payload.files) ? payload.files : []),
    ].filter((v): v is string => typeof v === 'string' && v.trim().length > 0);

    return Array.from(new Set(candidates));
  } catch {
    return [];
  }
}

function parseCliArgs(argv: string[]): HookCheckOptions {
  let projectRoot = process.env.SHADOW_TOOLCHAIN_PROJECT ?? process.cwd();
  let cacheDir: string | undefined;
  let freshLint = false;
  let strict = false;
  let errorExitCode = 2; // Claude Code PostToolUse 约定：退出码 2 将 stderr/stdout 诊断反馈给 Agent
  let json = false;
  const files: string[] = [];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--project' && argv[i + 1]) {
      projectRoot = argv[++i];
    } else if (arg === '--cache-dir' && argv[i + 1]) {
      cacheDir = argv[++i];
    } else if (arg === '--fresh') {
      freshLint = true;
    } else if (arg === '--strict') {
      strict = true;
    } else if (arg === '--json') {
      json = true;
    } else if (arg === '--exit-code' && argv[i + 1]) {
      errorExitCode = Number.parseInt(argv[++i], 10) || 2;
    } else if (!arg.startsWith('-')) {
      files.push(arg);
    }
  }

  return { projectRoot, cacheDir, files, freshLint, strict, errorExitCode, json };
}

async function readStdinIfPiped(): Promise<string> {
  if (process.stdin.isTTY) {
    return '';
  }
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function main(): Promise<void> {
  const opts = parseCliArgs(process.argv.slice(2));
  const stdinFiles = extractFilesFromHookPayload(await readStdinIfPiped());
  const targetFiles = Array.from(new Set([...opts.files, ...stdinFiles]));

  const workspace = new ShadowWorkspace(opts.projectRoot, opts.cacheDir);
  const client = new IpcClient(workspace.paths.socketPath, {
    timeoutMs: opts.freshLint ? 20_000 : 1_500,
  });

  try {
    const lint = opts.freshLint && targetFiles.length
      ? await client.triggerLint({ files: targetFiles }) : undefined;

    const res = await client.getDiagnostics({
      files: targetFiles.length > 0 ? targetFiles : undefined,
      includeCompactText: true,
      fresh: opts.freshLint || undefined,
      lintFailure: lint ? lint.lintFailure ?? null : undefined,
    });

    if (opts.json) {
      console.log(JSON.stringify(res, null, 2));
    } else if (res.diagnostics.length > 0) {
      // 有诊断时输出极简文本（优先写入 stderr 适配 Claude Code Hook 反馈，同时支持 stdout）
      console.error(res.compactText);
    }

    let errorCount = res.summary.errorCount;
    if (opts.freshLint) {
      if (res.lintFailure && (opts.json || !res.diagnostics.length)) {
        console.error(`[shadow-check] Lint incomplete: ${res.lintFailure}`);
      }
      const freshness = res.typecheckFreshness;
      if (freshness?.status !== 'complete' && freshness?.status !== 'not_applicable') {
        const status = freshness?.status ?? 'unverified';
        const detail = freshness && 'detail' in freshness
          ? freshness.detail
          : 'The daemon did not confirm a TypeScript watch cycle covering the save';
        const files = freshness && 'files' in freshness && freshness.files?.length
          ? `: ${freshness.files.join(', ')}` : '';
        console.error(`[shadow-check] Typecheck incomplete (${status}): ${detail}${files}`);
        if (opts.strict) process.exit(1);
        if (freshness && 'lintErrorCount' in freshness) errorCount = freshness.lintErrorCount ?? errorCount;
      }
    }

    if (opts.strict && res.lintFailure) process.exit(1);
    if (errorCount > 0) {
      process.exit(opts.errorExitCode);
    }
    process.exit(0);
  } catch (err) {
    if (opts.strict) {
      console.error(
        `[shadow-check] Daemon unavailable: ${err instanceof Error ? err.message : String(err)}`,
      );
      process.exit(1);
    }
    // 非 strict 模式下守护进程未启动不阻塞人类/AI 编辑流
    process.exit(0);
  }
}

function isCliEntry(entry?: string): boolean {
  if (!entry) return false;
  if (pathToFileURL(entry).href === import.meta.url) return true;
  try {
    return pathToFileURL(realpathSync(entry)).href === import.meta.url;
  } catch {
    return false;
  }
}

if (isCliEntry(process.argv[1])) {
  void main();
}

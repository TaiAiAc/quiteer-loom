import fs from 'node:fs';
import path from 'node:path';

const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'dist-electron',
  'out',
  'build',
  'target',
  '.cache',
]);

export interface IpcCallSite {
  channel: string;
  file: string;
  line: number;
  kind: 'tauri' | 'electron';
}

export interface IpcBridgeCheckResult {
  matchedCount: number;
  missingInBackend: IpcCallSite[];
  unusedInFrontend: IpcCallSite[];
  compactText: string;
}

function walkByExts(rootDir: string, exts: Set<string>): string[] {
  const out: string[] = [];
  const stack = [rootDir];
  while (stack.length > 0) {
    const dir = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      if (ent.isDirectory()) {
        if (!SKIP_DIRS.has(ent.name)) stack.push(path.join(dir, ent.name));
      } else if (ent.isFile() && exts.has(path.extname(ent.name).toLowerCase())) {
        out.push(path.join(dir, ent.name));
      }
    }
  }
  return out;
}

function lineOfIndex(content: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index; i += 1) {
    if (content.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

/**
 * Electron / Tauri 跨进程 IPC 对齐静态检查：
 * 比对前端 invoke() / ipcRenderer.invoke() 与后端 #[tauri::command] / ipcMain.handle()，
 * 1 秒揪出跨进程拼写错误或未注册的 IPC 通道。
 */
export function checkIpcBridge(projectRoot: string): IpcBridgeCheckResult {
  const absRoot = path.resolve(projectRoot);
  const rel = (p: string): string => path.relative(absRoot, p).split(path.sep).join('/');

  const frontendCalls: IpcCallSite[] = [];
  const backendHandlers = new Map<string, IpcCallSite>();

  // 1. 扫描前端调用点与 Electron ipcMain 注册点
  const jsFiles = walkByExts(absRoot, new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.vue']));
  const tauriInvokeRe = /\binvoke(?:<[^>]+>)?\(\s*['"]([a-zA-Z0-9_:-]+)['"]/g;
  const electronInvokeRe = /\bipcRenderer\.(?:invoke|send)\(\s*['"]([a-zA-Z0-9_:-]+)['"]/g;
  const electronHandleRe = /\bipcMain\.(?:handle|on)\(\s*['"]([a-zA-Z0-9_:-]+)['"]/g;

  for (const file of jsFiles) {
    let content: string;
    try {
      content = fs.readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    const relPath = rel(file);

    let m: RegExpExecArray | null;
    tauriInvokeRe.lastIndex = 0;
    while ((m = tauriInvokeRe.exec(content)) !== null) {
      frontendCalls.push({
        channel: m[1],
        file: relPath,
        line: lineOfIndex(content, m.index),
        kind: 'tauri',
      });
    }

    electronInvokeRe.lastIndex = 0;
    while ((m = electronInvokeRe.exec(content)) !== null) {
      frontendCalls.push({
        channel: m[1],
        file: relPath,
        line: lineOfIndex(content, m.index),
        kind: 'electron',
      });
    }

    electronHandleRe.lastIndex = 0;
    while ((m = electronHandleRe.exec(content)) !== null) {
      backendHandlers.set(m[1], {
        channel: m[1],
        file: relPath,
        line: lineOfIndex(content, m.index),
        kind: 'electron',
      });
    }
  }

  // 2. 扫描 Tauri Rust #[tauri::command] 注册点
  const rsFiles = walkByExts(absRoot, new Set(['.rs']));
  const tauriCmdRe = /#\[tauri::command[^\]]*\]\s*(?:pub\s+)?(?:async\s+)?fn\s+([a-zA-Z0-9_]+)/g;
  for (const file of rsFiles) {
    let content: string;
    try {
      content = fs.readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    const relPath = rel(file);
    let m: RegExpExecArray | null;
    tauriCmdRe.lastIndex = 0;
    while ((m = tauriCmdRe.exec(content)) !== null) {
      backendHandlers.set(m[1], {
        channel: m[1],
        file: relPath,
        line: lineOfIndex(content, m.index),
        kind: 'tauri',
      });
    }
  }

  const calledSet = new Set<string>();
  const missingInBackend: IpcCallSite[] = [];
  for (const call of frontendCalls) {
    calledSet.add(call.channel);
    if (!backendHandlers.has(call.channel)) {
      missingInBackend.push(call);
    }
  }

  const unusedInFrontend: IpcCallSite[] = [];
  let matchedCount = 0;
  for (const [channel, site] of backendHandlers.entries()) {
    if (calledSet.has(channel)) {
      matchedCount += 1;
    } else {
      unusedInFrontend.push(site);
    }
  }

  if (missingInBackend.length === 0 && unusedInFrontend.length === 0) {
    return {
      matchedCount,
      missingInBackend,
      unusedInFrontend,
      compactText: `OK: ${matchedCount} IPC channels aligned`,
    };
  }

  const lines = [`# IPC Bridge Check (${matchedCount} aligned)`];
  for (const miss of missingInBackend) {
    lines.push(`MISSING_BACKEND [${miss.kind}] '${miss.channel}' <- ${miss.file}:${miss.line}`);
  }
  for (const unused of unusedInFrontend) {
    lines.push(`UNUSED_BACKEND  [${unused.kind}] '${unused.channel}' @ ${unused.file}:${unused.line}`);
  }

  return {
    matchedCount,
    missingInBackend,
    unusedInFrontend,
    compactText: lines.join('\n'),
  };
}

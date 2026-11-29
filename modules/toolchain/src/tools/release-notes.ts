import { execFileSync } from 'node:child_process';
import type { ShadowWorkspace } from '../workspace/shadow-workspace.js';
import { listTaskPackets } from './task-packet.js';
import { listWorkspaceTodos } from './todos.js';

export interface ReleaseNotesResult {
  branch: string;
  changedFiles: string[];
  completedTodoCount: number;
  markdown: string;
}

function safeGit(projectRoot: string, args: string[]): string {
  try {
    return execFileSync('git', args, {
      cwd: projectRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 4000,
    }).trim();
  } catch {
    return '';
  }
}

/**
 * 纯静态生成给测试人员看的提测回归清单：
 * 结合当前分支 git diff --stat、最近提交、已完成的本地待办与已拉取任务包。
 */
export function generateReleaseNotes(
  projectRoot: string,
  workspace: ShadowWorkspace,
  baseRef?: string,
): ReleaseNotesResult {
  const branch = safeGit(projectRoot, ['rev-parse', '--abbrev-ref', 'HEAD']) || 'unknown';
  const diffRange = baseRef?.trim() ? `${baseRef.trim()}...HEAD` : 'HEAD~5..HEAD';
  let statOut = safeGit(projectRoot, ['diff', '--stat', diffRange]);
  if (!statOut) {
    statOut = safeGit(projectRoot, ['status', '--short']);
  }

  let nameOut = safeGit(projectRoot, ['diff', '--name-only', diffRange]);
  if (!nameOut) {
    nameOut = safeGit(projectRoot, ['diff', '--name-only']);
  }
  const changedFiles = nameOut
    ? nameOut
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean)
    : [];

  const commits = safeGit(projectRoot, ['log', '-n', '8', '--pretty=format:- %h %s']);
  const doneTodos = listWorkspaceTodos(workspace, 'done');
  const tasks = listTaskPackets(workspace);

  const focusAreas = new Set<string>();
  for (const f of changedFiles) {
    const low = f.toLowerCase();
    if (low.includes('ipc') || low.includes('src-tauri') || low.includes('electron')) {
      focusAreas.add('主进程 / IPC 通信与窗口交互');
    } else if (low.endsWith('.vue') || low.includes('/views/') || low.includes('/components/')) {
      focusAreas.add(`前端页面渲染与交互（${f.split('/').slice(-2).join('/')}）`);
    } else if (low.includes('store') || low.includes('api')) {
      focusAreas.add('接口请求与状态流转');
    }
  }

  const lines: string[] = [
    `# 提测回归清单（分支：${branch}）`,
    '',
    `> 生成时间：${new Date().toLocaleString()} · 变更文件数：${changedFiles.length} · 已完成待办：${doneTodos.length}`,
    '',
    '## 1. 已闭环待办与任务',
  ];

  if (doneTodos.length === 0 && tasks.length === 0) {
    lines.push('- （暂无已标记完成的待办或任务包记录）');
  } else {
    for (const t of doneTodos.slice(0, 12)) {
      lines.push(`- [待办 ${t.id}] ${t.title}`);
    }
    for (const tk of tasks.slice(0, 8)) {
      lines.push(`- [任务 ${tk.taskId}] ${tk.title}（迭代 ${tk.releaseVersion ?? '未标注'} · ${tk.latestRev}）`);
    }
  }

  lines.push('', '## 2. 建议测试重点回归');
  if (focusAreas.size === 0) {
    lines.push('- 建议按最近提交记录进行核心主链路冒烟回归');
  } else {
    for (const area of Array.from(focusAreas).slice(0, 6)) {
      lines.push(`- ${area}`);
    }
  }

  if (commits) {
    lines.push('', '## 3. 最近提交记录', commits);
  }
  if (statOut) {
    lines.push('', '## 4. 代码变更统计', '```text', statOut, '```');
  }

  return {
    branch,
    changedFiles,
    completedTodoCount: doneTodos.length,
    markdown: lines.join('\n'),
  };
}

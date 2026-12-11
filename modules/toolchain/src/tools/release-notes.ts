import { execFileSync } from 'node:child_process';
import { parsePorcelainV1Z } from './git-porcelain.js';
import type { ShadowWorkspace } from '../workspace/shadow-workspace.js';
import { listTaskPackets } from './task-packet.js';
import { listWorkspaceTodos } from './todos.js';

export interface ReleaseNotesResult {
  branch: string;
  changedFiles: string[];
  completedTodoCount: number;
  markdown: string;
}

function git(root: string, args: string[]): string {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' }, stdio: ['ignore', 'pipe', 'pipe'], timeout: 4000 });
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
  let branch: string;
  let gitAvailable = true;
  try { branch = git(projectRoot, ['symbolic-ref', '--short', 'HEAD']).trim(); }
  catch (error) {
    const failure = error as NodeJS.ErrnoException & { stderr?: string };
    if (failure.code === 'ENOENT' || failure.stderr?.includes('not a git repository')) {
      gitAvailable = false;
      branch = 'unknown';
    } else {
      branch = git(projectRoot, ['rev-parse', '--short', 'HEAD']).trim();
    }
  }
  let range: string | undefined;
  if (baseRef?.trim()) {
    let base: string;
    try { base = git(projectRoot, ['rev-parse', '--verify', '--end-of-options', baseRef.trim() + '^{commit}']).trim(); }
    catch { throw new Error('无效的发布基线：' + baseRef); }
    range = base + '...HEAD';
  } else if (gitAvailable) {
    try { git(projectRoot, ['rev-parse', '--verify', 'HEAD~5']); range = 'HEAD~5..HEAD'; }
    catch { /* A short history uses the current worktree. */ }
  }
  const status = range || !gitAvailable ? '' : git(projectRoot, ['status', '--porcelain=v1', '-z', '--untracked-files=all']);
  const changedFiles = range
    ? git(projectRoot, ['diff', '--name-only', '-z', range, '--']).split('\0').filter(Boolean)
    : [...new Set(parsePorcelainV1Z(status))];
  const statOut = range ? git(projectRoot, ['diff', '--stat', range, '--']).trimEnd() : changedFiles.join('\n');
  const commits = range ? git(projectRoot, ['log', '-n', '8', '--pretty=format:- %h %s', range.replace('...', '..'), '--']) : '';
  const scope = gitAvailable ? range ?? '当前工作树（含暂存与未跟踪文件）' : 'Git 不可用，仅汇总本地待办与任务';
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
    `> 生成时间：${new Date().toLocaleString()} · 范围：${scope} · 变更文件数：${changedFiles.length} · 已完成待办：${doneTodos.length}`,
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
      lines.push(`- [任务 ${tk.taskId}] ${tk.title}（版本 r${tk.currentVersion} · 共 ${tk.versionCount} 批）`);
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

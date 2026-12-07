import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { feishuTaskMethods, type AgentCaller, type FeishuTaskOperation, type FeishuTaskResult } from '@shadow/protocol';
import { IpcClient } from '../ipc/client.js';
import { FEISHU_TASK_TIMEOUT_MS, feishuTaskFailure, runDesktopFeishuTasks, taskSettings } from '../tools/feishu-tasks.js';
import { ShadowWorkspace } from '../workspace/shadow-workspace.js';

const options = {
  project: { type: 'string' },
  'cache-dir': { type: 'string' },
  agent: { type: 'string' },
  tasklist: { type: 'string' },
  status: { type: 'string' },
  mine: { type: 'boolean' },
  comment: { type: 'string' },
  complete: { type: 'boolean' },
  'require-clean-check': { type: 'boolean' },
  'allow-complete': { type: 'string' },
  json: { type: 'boolean' },
} as const;

const commands = {
  list: ['tasklist', 'status', 'mine'],
  show: [],
  claim: ['comment'],
  report: ['comment', 'complete', 'require-clean-check'],
  settings: ['allow-complete'],
  'desktop-list': ['tasklist', 'status'],
  'desktop-show': [],
  'desktop-comment': [],
} as const;

export async function feishuTasksCli(argv: string[]): Promise<number> {
  if (argv.length === 0 || argv[0] === '--help') {
    console.log([
      'shadow-daemon feishu-tasks list [--tasklist <guid> | --mine] [--status open|completed] --json',
      'shadow-daemon feishu-tasks show <task_guid> --json',
      'shadow-daemon feishu-tasks claim <task_guid> [--comment <text>] --json',
      'shadow-daemon feishu-tasks report <task_guid> --comment <text> [--complete] [--require-clean-check] --json',
      'shadow-daemon feishu-tasks settings [--allow-complete true|false] --json',
    ].join('\n'));
    return 0;
  }
  let result: FeishuTaskResult;
  try {
    const command = argv[0] as keyof typeof commands;
    if (!Object.hasOwn(commands, command)) throw new Error('未知飞书任务操作。');
    const { values, positionals } = parseArgs({ args: argv.slice(1), options, allowPositionals: true });
    const flags: readonly string[] = ['project', 'cache-dir', 'agent', 'json', ...commands[command]];
    const unexpected = Object.keys(values).find(flag => !flags.includes(flag));
    if (unexpected) throw new Error('此操作不支持 --' + unexpected + '。');
    const expectsTask = ['show', 'claim', 'report', 'desktop-show'].includes(command);
    if (positionals.length !== Number(expectsTask)) throw new Error(expectsTask ? '请提供一个 task_guid。' : '此操作不接受额外参数。');
    if (values['allow-complete'] !== undefined && !['true', 'false'].includes(values['allow-complete'])) {
      throw new Error('--allow-complete 仅接受 true 或 false。');
    }
    const input = {
      task_guid: positionals[0], tasklist: values.tasklist, status: values.status, mine: values.mine,
      comment: values.comment, complete: values.complete, requireCleanCheck: values['require-clean-check'],
      caller: (values.agent ?? process.env.SHADOW_AGENT ?? process.env.SHADOW_CALLER ?? 'hook-cli') as AgentCaller,
    };
    if (command === 'settings') {
      try {
        result = { ok: true, data: await taskSettings(values['allow-complete'] === undefined ? undefined : values['allow-complete'] === 'true') };
      } catch (error) { result = feishuTaskFailure(error); }
    } else if (command === 'desktop-comment') {
      result = await runDesktopFeishuTasks('comment', JSON.parse(readFileSync(0, 'utf8')));
    } else if (command === 'desktop-list' || command === 'desktop-show') {
      result = await runDesktopFeishuTasks(command === 'desktop-list' ? 'list' : 'show', input);
    } else {
      const workspace = new ShadowWorkspace(values.project ?? process.cwd(), values['cache-dir']);
      const client = new IpcClient(workspace.paths.socketPath);
      try {
        result = await client.call<FeishuTaskResult>(feishuTaskMethods[command as FeishuTaskOperation], input, FEISHU_TASK_TIMEOUT_MS);
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        result = feishuTaskFailure(new Error('无法确认飞书任务操作，请检查工作区守护进程。' + detail
          + (command === 'claim' || command === 'report' ? ' 请先核对飞书记录再重试。' : '')));
      }
    }
  } catch (error) {
    result = feishuTaskFailure(error, 'FEISHU_TASK_INVALID_INPUT');
  }
  console.log(JSON.stringify(result));
  // The Tauri command reads stdout on success and stderr on nonzero exit.
  if (!result.ok && (argv[0].startsWith('desktop-') || process.env.QUITEER_HISTORY_CALLER === 'desktop')) {
    console.error(JSON.stringify(result));
  }
  return result.ok ? 0 : 1;
}

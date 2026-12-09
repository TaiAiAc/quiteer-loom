import type { PluginDoctorCheck, PluginRuntimeContext } from '@shadow/protocol';
import type { TaskRequest } from '../tools/feishu-tasks.js';
import { loadPluginModule } from './adapters.js';

export const FEISHU_PLUGIN_ID = 'quiteer-plugin-feishu-tables';
export const FEISHU_MANIFEST = new URL('../../../plugins/feishu-tables/plugin.json', import.meta.url);

export async function doctorFeishu(ctx: PluginRuntimeContext): Promise<PluginDoctorCheck[]> {
  const { doctor } = await loadPluginModule<{
    doctor(ctx: PluginRuntimeContext): Promise<PluginDoctorCheck[]>;
  }>(new URL('./src/runtime.mjs', FEISHU_MANIFEST));
  return doctor(ctx);
}

type CommandOptions = {
  cacheBaseDir: string;
  projectRoot: string;
  caller: string;
  requestId?: string;
  input?: string;
};

export async function runFeishuCommand(args: string[], ctx: PluginRuntimeContext, options: CommandOptions): Promise<string> {
  const { runWorkspaceCommand } = await loadPluginModule<{
    runWorkspaceCommand(args: string[], ctx: PluginRuntimeContext, options: CommandOptions): Promise<string>;
  }>(new URL('./src/cli.mjs', FEISHU_MANIFEST));
  return runWorkspaceCommand(args, ctx, options);
}

export async function openWorkspaceFeishuTaskRequest(ctx: PluginRuntimeContext): Promise<TaskRequest> {
  const { createTaskRequest } = await loadPluginModule<{
    createTaskRequest(ctx: PluginRuntimeContext): TaskRequest;
  }>(new URL('./src/task-client.mjs', FEISHU_MANIFEST));
  return createTaskRequest(ctx);
}

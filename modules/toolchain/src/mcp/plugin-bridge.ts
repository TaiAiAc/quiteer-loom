import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema, type CallToolRequest, type ListToolsRequest } from '@modelcontextprotocol/sdk/types.js';
import { connectPluginDaemon } from '../cli/plugin-cli.js';
import { ShadowWorkspace } from '../workspace/shadow-workspace.js';

const [id, project] = process.argv.slice(2);
const workspace = new ShadowWorkspace(project);
const server = new Server({ name: id, version: '1' }, { capabilities: { tools: {} } });
async function forward(request: CallToolRequest | ListToolsRequest) {
  const client = await connectPluginDaemon(workspace);
  const reply = await client.call<{ ok: boolean; result: Record<string, unknown>; code?: string; message?: string }>(
    'plugin_command', { command: 'plugin_mcp', id, request }, 32_000);
  if (!reply.ok) throw new Error(reply.code + ': ' + reply.message);
  return reply.result;
}
server.setRequestHandler(ListToolsRequestSchema, forward);
server.setRequestHandler(CallToolRequestSchema, forward);
await server.connect(new StdioServerTransport());

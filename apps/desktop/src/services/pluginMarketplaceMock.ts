import { parseLoomPluginManifest, PLUGIN_SECRET_MASK } from '@shadow/protocol';
import type {
  MarketplacePlugin, MarketplaceRequest, MarketplaceSnapshot, MarketplaceMockTransport,
  PluginDetails, PluginEntry, PluginLog,
} from './pluginMarketplaceApi';

const mib = 1024 ** 2;
const sampleTime = '2026-12-09T21:04:12+08:00';

interface PreviewDescriptor {
  id?: string; name?: string; description?: string; version?: string;
  manifestVersion?: number; market?: Record<string, unknown>;
}

function previewCatalog(descriptors: PreviewDescriptor[]): PluginEntry[] {
  return descriptors.filter(raw => raw.manifestVersion || raw.market).map(raw => {
    const { id, name, description, version } = raw;
    const manifest = parseLoomPluginManifest(raw.market ? { ...raw.market, id, name, description, version } : raw);
    const enabled = ['quiteer-plugin-feishu-tables','lanhu-design','ai-harness','graphify'].includes(manifest.id);
    const plugin: MarketplacePlugin = {
      id: manifest.id, name: manifest.name, description: manifest.description, version: manifest.version,
      category: manifest.category, mode: manifest.runtimeMode, icon: 'lucide:layers', enabled,
      recommended: manifest.recommendedForStacks.includes('vue'), status: enabled ? 'idle' : 'disabled',
      latestMs: null, p50Ms: null, cacheBytes: 0, doctor: [],
    };
    if (manifest.id === 'graphify') {
      plugin.status = 'circuit_open';
      plugin.statusDetail = '连续调用超时';
      plugin.cacheBytes = 5 * mib;
    }
    if (manifest.uiSurface !== 'workspace-page') return { ...plugin, uiSurface: manifest.uiSurface };
    return { ...plugin, uiSurface: 'workspace-page', workspacePage: manifest.id === 'quiteer-plugin-feishu-tables' ? 'sources-feishu' : 'sources-lanhu' };
  });
}

function sampleDetails(plugin: PluginEntry, cacheWorkspace: string): PluginDetails {
  const configSchema: PluginDetails['configSchema'] = plugin.id === 'dbhub'
    ? [{ key: 'connection', label: '只读连接字符串', type: 'string', secret: true, required: true, description: '使用数据库管理员分配的只读账号。' }]
    : [
        { key: 'timeout', label: '查询超时（秒）', type: 'number', min: 1, max: 180, required: true },
        { key: 'token', label: '访问令牌', type: 'string', secret: true },
        { key: 'localOnly', label: '仅处理本地项目', type: 'boolean' },
      ];

  return {
    configSchema,
    config: plugin.id === 'dbhub' ? {} : { timeout: 45, token: PLUGIN_SECRET_MASK, localOnly: true },
    cachePath: `~/.cache/shadow-toolchain/${cacheWorkspace}/plugins/${plugin.id}/`,
    aiTools: [
      { name: 'Codex', status: 'synced' },
      { name: 'Claude Code', status: 'synced' },
      { name: 'Cursor MCP', status: 'pending' },
    ],
    capabilities: {
      graphify: ['graphify query', 'graphify path', 'graphify explain'],
      playwright: ['browser_snapshot', 'browser_console_messages'],
      dbhub: ['describe_schema', 'query_read_only'],
    }[plugin.id] ?? [],
  };
}

interface MockWorkspace {
  snapshot: MarketplaceSnapshot;
  details: Map<string, PluginDetails>;
  logs: Map<string, PluginLog[]>;
  sequence: number;
}

function createWorkspace(projectRoot: string, catalog: PluginEntry[]): MockWorkspace {
  const plugins = structuredClone(catalog);
  if (!projectRoot) for (const plugin of plugins) {
    plugin.enabled = false;
    plugin.status = 'disabled';
  }
  const stack = projectRoot ? ['Vue 3', 'TypeScript', 'Tauri'] : [];
  for (const plugin of plugins) plugin.recommended &&= stack.length > 0;
  const hash = Array.from(projectRoot).reduce((value, char) => Math.imul(value, 31) + char.charCodeAt(0), 0) >>> 0;
  return {
    snapshot: {
      plugins, stack, isolationProtected: true,
      calls: [
        { id: 'call-3', timestamp: sampleTime, caller: 'Codex', pluginName: '飞书套件', tool: 'read_feishu_table', durationMs: 182, status: 'success' },
        { id: 'call-2', timestamp: '2026-12-09T21:03:45+08:00', caller: 'Claude Code', pluginName: 'Context7', tool: 'query_docs', durationMs: 412, status: 'success' },
        { id: 'call-1', timestamp: '2026-12-09T21:02:18+08:00', caller: 'Cursor MCP', pluginName: 'Graphify 代码图谱', tool: 'graphify query', durationMs: 45000, status: 'failure' },
      ],
    },
    details: new Map(plugins.map(entry => [entry.id, sampleDetails(entry, projectRoot ? hash.toString(16) : 'demo')])),
    logs: new Map(plugins.map(entry => [entry.id, [
      { id: 'initial', timestamp: sampleTime, level: entry.status === 'circuit_open' ? 'error' : entry.status === 'degraded' ? 'warning' : 'info',
        message: entry.statusDetail ?? (entry.enabled ? '插件运行环境已就绪。' : '插件尚未启用。') },
    ]])),
    sequence: 0,
  };
}

export function createMarketplaceMock(descriptors = Object.values(import.meta.glob<PreviewDescriptor>(
  ['../../../../modules/plugins/*/plugin.json', '../../../../plugins/*/plugin.json'], { eager: true, import: 'default' },
))): MarketplaceMockTransport {
  const catalog = previewCatalog(descriptors);
  const workspaces = new Map<string, MockWorkspace>();

  return async (request: MarketplaceRequest) => {
    const { projectRoot } = request;
    let state = workspaces.get(projectRoot);
    if (!state) {
      state = createWorkspace(projectRoot, catalog);
      workspaces.set(projectRoot, state);
    }
    const pluginId = 'pluginId' in request ? request.pluginId : undefined;
    const entry = state.snapshot.plugins.find(item => item.id === pluginId);
    const details = entry && state.details.get(entry.id);
    const logs = entry && state.logs.get(entry.id);
    const success = () => ({
      ok: true as const, version: 1 as const,
      snapshot: structuredClone(state.snapshot),
      details: details && ['details', 'save-config', 'sync-ai-tools'].includes(request.action)
        ? structuredClone(details)
        : undefined,
      logs: request.action === 'logs' && logs ? structuredClone(logs) : undefined,
    });
    if (request.action === 'snapshot' || (request.action === 'doctor' && !pluginId)) return success();
    if (!entry || !details || !logs) {
      return { ok: false, code: 'PLUGIN_NOT_FOUND', message: '插件不存在。', incomplete: true };
    }

    let log: string;
    switch (request.action) {
      case 'logs':
      case 'details':
        return success();
      case 'set-enabled':
        entry.enabled = request.enabled;
        entry.status = !entry.enabled ? 'disabled' : entry.doctor.some(c => c.status === 'missing') ? 'degraded' : 'idle';

        log = request.enabled ? '已启用插件。' : '已停用插件。';
        break;
      case 'doctor':
        log = '环境体检已完成。';
        break;
      case 'save-config':
        details.config = { ...details.config, ...request.config };
        for (const field of details.configSchema) {
          if (field.type === 'string' && field.secret && Object.hasOwn(details.config, field.key)) {
            details.config[field.key] = PLUGIN_SECRET_MASK;
          }
        }
        if (entry.id === 'dbhub' && details.config.connection) {
          entry.doctor = [{ id: 'mcp', label: '数据库连接', status: 'pass', message: '演示连接已配置。' }];
          entry.status = 'idle';
          entry.statusDetail = undefined;
        }
        log = '已保存插件配置。';
        break;
      case 'clear-cache':
        entry.cacheBytes = 0;
        log = '已清理外部缓存。';
        break;
      case 'sync-ai-tools':
        details.aiTools = details.aiTools?.map(tool => tool.status === 'unavailable' ? tool : { ...tool, status: 'synced' });
        log = '已同步 AI 工具配置。';
        break;
      case 'recover':
      case 'restart':
        if (!entry.enabled
          || (request.action === 'recover' && entry.status !== 'circuit_open')) {
          return { ok: false, code: 'INVALID_PLUGIN_STATE', message: '当前状态无法执行此操作。', incomplete: true };
        }
        if (entry.doctor.some(check => check.status === 'missing')) {
          return { ok: false, code: 'PLUGIN_DEPENDENCY_MISSING', message: '请先处理环境体检中缺失的依赖。', incomplete: true };
        }
        entry.status = entry.mode === 'daemon-sidecar' || entry.mode === 'in-process' ? 'running' : 'idle';
        entry.statusDetail = undefined;
        log = request.action === 'recover' ? '熔断已解除，等待下一次调用。' : '已重启插件。';
        break;
    }
    const id = String(++state.sequence);
    const timestamp = new Date(Date.parse(sampleTime) + state.sequence * 1000).toISOString();
    logs.unshift({ id, timestamp, level: 'info', message: log });
    return success();
  };
}

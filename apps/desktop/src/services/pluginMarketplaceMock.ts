import { PLUGIN_SECRET_MASK } from '@shadow/protocol';
import type {
  MarketplacePlugin, MarketplaceRequest, MarketplaceSnapshot, MarketplaceMockTransport,
  PluginDetails, PluginEntry, PluginLog,
} from './pluginMarketplaceApi';

const mib = 1024 ** 2;
const sampleTime = '2026-12-09T21:04:12+08:00';

function samplePlugin(
  entry: Pick<MarketplacePlugin, 'id' | 'name' | 'description' | 'category' | 'icon' | 'mode'>,
  state: Partial<MarketplacePlugin>,
): MarketplacePlugin {
  return {
    version: '1.0.0', enabled: true, recommended: false, status: 'idle',
    latestMs: null, p50Ms: null, cacheBytes: 0, doctor: [], ...entry, ...state,
  };
}

const catalog: PluginEntry[] = [
  {
    ...samplePlugin({ id: 'feishu', name: '飞书套件', description: '管理工作区表格、任务与知识库资料。', category: '需求与设计', icon: 'lucide:table-2', mode: 'in-process' },
      { status: 'running', latestMs: 142, p50Ms: 128, cacheBytes: 12.4 * mib }),
    uiSurface: 'workspace-page', workspacePage: 'sources-feishu',
  },
  {
    ...samplePlugin({ id: 'lanhu', name: '蓝湖设计稿', description: '查看原型快照，管理设计资料和缓存。', category: '需求与设计', icon: 'lucide:layers', mode: 'daemon-sidecar' },
      { status: 'running', latestMs: 210, p50Ms: 182, cacheBytes: 24.8 * mib }),
    uiSurface: 'workspace-page', workspacePage: 'sources-lanhu',
  },
  {
    ...samplePlugin({ id: 'graphify', name: 'Graphify 代码图谱', description: '通过 AST 生成跨文件调用图，图谱存放在外置缓存。', category: '代码智能', icon: 'lucide:network', mode: 'external-cli' },
      { version: '0.9.127', status: 'circuit-open', statusDetail: '连续调用超时', cacheBytes: 5 * mib,
        recommended: true, recommendation: 'TypeScript', doctor: [
          { id: 'python', label: 'Python', version: '3.12.4', status: 'pass' },
          { id: 'uv', label: 'uv', version: '0.5.11', status: 'pass' },
          { id: 'graphify', label: 'Graphify CLI', version: '0.9.127', status: 'warning', message: '上次查询超时，可以解除熔断后重试。' },
        ] }),
    uiSurface: 'drawer',
  },
  {
    ...samplePlugin({ id: 'context7', name: 'Context7', description: '按依赖版本查阅框架与库的官方文档。', category: '文档', icon: 'lucide:book-open', mode: 'mcp-bridge' },
      { status: 'degraded', statusDetail: '上游响应较慢', recommended: true, recommendation: 'Vue 3', latestMs: 412, p50Ms: 88, cacheBytes: 0.4 * mib }),
    uiSurface: 'toggle',
  },
  {
    ...samplePlugin({ id: 'playwright', name: 'Playwright CLI & DevTools', description: '通过本地浏览器检查桌面端 WebView 和 H5 页面。', category: '多端验证', icon: 'lucide:panels-top-left', mode: 'external-cli' },
      { latestMs: 64, p50Ms: 61, recommended: true, recommendation: 'Vue 3 · Tauri', doctor: [
        { id: 'node', label: 'Node.js', status: 'pass', version: '22.18.0' },
        { id: 'chromium', label: 'Playwright Chromium', status: 'warning', message: '可按需安装 Playwright 管理的 Chromium。', installCommand: 'npx playwright install chromium' },
      ] }),
    uiSurface: 'drawer',
  },
  {
    ...samplePlugin({ id: 'dbhub', name: 'DBHub 数据库', description: '只读查询数据库并查看表结构。', category: '数据库', icon: 'lucide:database', mode: 'mcp-bridge' },
      { enabled: false, status: 'degraded', statusDetail: '需要配置数据库连接' }),
    uiSurface: 'drawer',
  },
  {
    ...samplePlugin({ id: 'vue-tools', name: 'Vue 语言工具', description: '为 Vue 单文件组件提供模板与 TypeScript 类型检查。', category: '代码智能', icon: 'lucide:code-xml', mode: 'external-cli' },
      { enabled: false, recommended: true, recommendation: 'Vue 3' }),
    uiSurface: 'toggle',
  },
  {
    ...samplePlugin({ id: 'shellcheck', name: 'ShellCheck', description: '检查 Shell 脚本中的语法问题与可移植性。', category: '诊断与运维', icon: 'lucide:terminal', mode: 'external-cli' },
      { enabled: false, status: 'degraded', statusDetail: '缺少 ShellCheck CLI', doctor: [
        { id: 'cli', label: 'ShellCheck CLI', status: 'missing', installCommand: 'winget install --id koalaman.shellcheck --exact' },
      ] }),
    uiSurface: 'toggle',
  },
];

function sampleDetails(plugin: PluginEntry, cacheWorkspace: string): PluginDetails {
  const configSchema: PluginDetails['configSchema'] = plugin.id === 'dbhub'
    ? [
        { key: 'connection', label: '只读连接字符串', type: 'string', secret: true, required: true, description: '使用数据库管理员分配的只读账号。' },
        { key: 'dbType', label: '数据库类型（postgres / mysql / sqlite / sqlserver）', type: 'string', required: true },
        { key: 'readonly', label: '只读模式', type: 'boolean', description: '使用只读权限探查数据库结构。' },
      ]
    : [
        { key: 'timeout', label: '查询超时（秒）', type: 'number', min: 1, max: 180, required: true },
        { key: 'token', label: '访问令牌', type: 'string', secret: true },
        { key: 'localOnly', label: '仅处理本地项目', type: 'boolean' },
      ];

  return {
    configSchema,
    config: plugin.id === 'dbhub' ? { readonly: true } : { timeout: 45, token: PLUGIN_SECRET_MASK, localOnly: true },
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

function createWorkspace(projectRoot: string): MockWorkspace {
  const plugins = structuredClone(catalog);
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
      { id: 'initial', timestamp: sampleTime, level: entry.status === 'circuit-open' ? 'error' : entry.status === 'degraded' ? 'warning' : 'info',
        message: entry.statusDetail ?? (entry.enabled ? '插件运行环境已就绪。' : '插件尚未启用。') },
    ]])),
    sequence: 0,
  };
}

export function createMarketplaceMock(): MarketplaceMockTransport {
  const workspaces = new Map<string, MockWorkspace>();

  return async (request: MarketplaceRequest) => {
    const { projectRoot } = request;
    let state = workspaces.get(projectRoot);
    if (!state) {
      state = createWorkspace(projectRoot);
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
        log = request.enabled ? '已启用插件。' : '已停用插件。';
        break;
      case 'doctor':
        if (entry.id === 'dbhub' && !details.config.connection) {
          const runtimePath = `C:/fixtures/quiteer-loom/.cache/shadow-toolchain/${'b7cd7288'.repeat(8)}/plugins/dbhub/runtime`;
          entry.doctor = [
            {
              id: 'dbhub', label: '@bytebase/dbhub', status: 'missing',
              message: `请将 DBHub 安装到当前插件的运行目录：${runtimePath}`,
              installCommand: `npm --prefix '${runtimePath}' install --no-save --package-lock=false @bytebase/dbhub@2.1.0`,
            },
            { id: 'mcp', label: '数据库连接', status: 'missing', message: '配置只读连接后重新体检。' },
          ];
        }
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
        if (!entry.enabled || (request.action === 'restart' && entry.status === 'circuit-open')
          || (request.action === 'recover' && entry.status !== 'circuit-open')) {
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

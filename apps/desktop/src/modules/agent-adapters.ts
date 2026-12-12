export type AgentAdapterId = 'claude-code' | 'cursor' | 'antigravity' | 'codex' | 'deepseek';

export interface AgentBundleOptions {
  externalMcp?: McpServerCommands;
  /** 影子实时诊断（oxlint 快通道 + TS 7.1 / vue-tsc 热通道与 Post-Edit Hook） */
  enableDiagnostics?: boolean;
  /** Rust 仓库地图与源码骨架读取（shadow-check map / skim） */
  enableRepoMap?: boolean;
  /** IPC 桥校验与文件影响面分析 */
  enableIpcAndImpact?: boolean;
  /** 工作区待办队列与 0 报错提醒 */
  enableWorkspaceTodos?: boolean;
  /** 零侵入 Git 安全快照 */
  enableGitSnapshots?: boolean;
  /** 外部插件底座 */
  enablePluginsHub?: boolean;
  /** 是否同时注入 Google Chrome DevTools MCP（让 Agent 查看 DOM / Console / 网络与 Electron 渲染页） */
  includeChromeDevTools: boolean;
  /** 是否附带 Google Modern Web Guidance Skill 安装命令（约束现代 CSS/JS 最佳实践） */
  includeModernWebGuidance: boolean;
  /** Windows 桌面原生操作 MCP（CursorTouch/Windows-MCP，基于 UI Automation 无障碍树） */
  includeWindowsMcp?: boolean;
  /** macOS 桌面原生操作 MCP（openclaw/Peekaboo，24 个 Accessibility 与截图工具） */
  includeMacPeekaboo?: boolean;
  /** 可选：解析后的内置 MCP 可执行命令（例如 node 绝对路径；未传时回退 shadow-mcp） */
  mcpCommand?: string;
  /** 可选：内置 MCP 入口前置参数（例如 [".../resources/toolchain/dist/mcp/server.js"]） */
  mcpPrefixArgs?: string[];
}

export const DEFAULT_AGENT_BUNDLE_OPTIONS: Required<Omit<AgentBundleOptions, 'mcpCommand' | 'mcpPrefixArgs' | 'externalMcp'>> = {
  enableDiagnostics: true,
  enableRepoMap: true,
  enableIpcAndImpact: true,
  enableWorkspaceTodos: true,
  enableGitSnapshots: true,
  enablePluginsHub: true,
  includeChromeDevTools: true,
  includeModernWebGuidance: true,
  includeWindowsMcp: true,
  includeMacPeekaboo: true,
};

export function computeDisabledCapabilities(options: Partial<AgentBundleOptions>): string[] {
  const merged = { ...DEFAULT_AGENT_BUNDLE_OPTIONS, ...options };
  const disabled: string[] = [];
  if (!merged.enableDiagnostics) disabled.push('diagnostics');
  if (!merged.enableRepoMap) disabled.push('repo-map');
  if (!merged.enableIpcAndImpact) disabled.push('ipc-impact');
  if (!merged.enableWorkspaceTodos) disabled.push('todos');
  if (!merged.enableGitSnapshots) disabled.push('snapshots');
  if (!merged.enablePluginsHub) disabled.push('plugins');
  return disabled;
}

export interface AgentConfigBlock {
  key: string;
  title: string;
  targetPath: string;
  format: 'JSON' | 'TOML' | 'CLI' | 'MD';
  description: string;
  content: string;
}

export interface AgentAdapterGuide {
  id: AgentAdapterId;
  name: string;
  tag: string;
  tipTitle: string;
  tipBody: string;
  blocks: AgentConfigBlock[];
}

type McpServerCommands = Record<string, { command: string; args: string[] }>;

function buildJsonMcpServers(safePath: string, options: AgentBundleOptions): McpServerCommands {
  const disabled = computeDisabledCapabilities(options);
  const mcpCmd = options.mcpCommand?.trim() || 'shadow-mcp';
  const shadowArgs = [...(options.mcpPrefixArgs ?? [])];
  if (safePath) {
    shadowArgs.push('--project', safePath);
  }
  if (disabled.length > 0) {
    shadowArgs.push(`--disable=${disabled.join(',')}`);
  }
  const servers: McpServerCommands = {
    'shadow-toolchain': {
      command: mcpCmd,
      args: shadowArgs,
    },
  };
  return { ...servers, ...selectExternalMcp(options) };
}

export function selectExternalMcp(options: AgentBundleOptions): McpServerCommands {
  const external = options.externalMcp ?? {};
  const servers: McpServerCommands = {};
  if (options.includeChromeDevTools && external['chrome-devtools']) servers['chrome-devtools'] = external['chrome-devtools'];
  if (options.includeWindowsMcp && external['windows-mcp']) servers['windows-mcp'] = external['windows-mcp'];
  if (options.includeMacPeekaboo && external.peekaboo) servers.peekaboo = external.peekaboo;
  return servers;
}

function buildModernWebGuidanceBlock(): AgentConfigBlock {
  return {
    key: 'modern-web-guidance',
    title: '可选增强：安装 Modern Web Guidance Skill',
    targetPath: 'Terminal (项目根目录)',
    format: 'CLI',
    description: 'Chrome 团队维护的现代 Web 平台最佳实践规则集，减少 AI 生成过时 CSS/JS 写法。',
    content: 'npx skills add GoogleChrome/modern-web-guidance -g -y',
  };
}

export function buildAgentAdapterGuides(
  projectRoot: string,
  options: AgentBundleOptions = DEFAULT_AGENT_BUNDLE_OPTIONS,
): AgentAdapterGuide[] {
  const safePath = projectRoot.trim();
  const disabled = computeDisabledCapabilities(options);
  const jsonServers = buildJsonMcpServers(safePath, options);
  const mwgBlocks = options.includeModernWebGuidance ? [buildModernWebGuidanceBlock()] : [];

  const mcpCmd = options.mcpCommand?.trim() || 'shadow-mcp';
  const codexArgs = [...(options.mcpPrefixArgs ?? [])];
  if (safePath) {
    codexArgs.push('--project', safePath);
  }
  codexArgs.push('--agent', 'codex');
  if (disabled.length > 0) {
    codexArgs.push(`--disable=${disabled.join(',')}`);
  }
  const codexTomlLines = [
    '[mcp_servers.shadow-toolchain]',
    `command = ${JSON.stringify(mcpCmd)}`,
    `args = [${codexArgs.map((a) => JSON.stringify(a)).join(', ')}]`,
  ];
  for (const [name, server] of Object.entries(jsonServers)) {
    if (name !== 'shadow-toolchain') codexTomlLines.push('', `[mcp_servers.${name}]`,
      'command = ' + JSON.stringify(server.command), 'args = ' + JSON.stringify(server.args));
  }

  return [
    {
      id: 'claude-code',
      name: 'Claude Code',
      tag: 'Hook + MCP',
      tipTitle: '零打扰反馈机制',
      tipBody:
        '无报错时 shadow-check 完全静默放行；有报错时以退出码 2 自动把极简错误喂回对话。勾选 Chrome DevTools MCP 后，Agent 还能直接看浏览器控制台与 DOM。',
      blocks: [
        {
          key: 'claude-hook',
          title: '1. Post-Edit Hook（自动实时质检）',
          targetPath: '~/.claude/settings.json',
          format: 'JSON',
          description: '支持粘贴或一键写入 settings.json，每次 Edit / Write 后毫秒级触发。',
          content: JSON.stringify(
            {
              hooks: {
                UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'shadow-check source-prompt --agent claude-code', timeout: 310 }] }],
                SessionStart: [
                  {
                    hooks: [{ type: 'command', command: 'shadow-check bootstrap --agent claude-code' }],
                  },
                ],
                PreToolUse: [
                  {
                    matcher: 'Bash|Edit|Write|MultiEdit',
                    hooks: [{ type: 'command', command: 'shadow-check guard --agent claude-code' }],
                  },
                ],
                PostToolUse: [
                  {
                    matcher: 'Edit|Write|MultiEdit',
                    hooks: [{ type: 'command', command: 'shadow-check --fresh --agent claude-code' }],
                  },
                ],
              },
            },
            null,
            2,
          ),
        },
        {
          key: 'claude-mcp',
          title: options.includeChromeDevTools
            ? '2. MCP Server（Quiteer 影子诊断 + Chrome DevTools）'
            : '2. MCP Server（Quiteer 影子诊断）',
          targetPath: '~/.claude.json',
          format: 'JSON',
          description: '将所选 MCP 合并到 Claude Code 用户配置，保留其他服务和设置。',
          content: JSON.stringify({ mcpServers: jsonServers }, null, 2),
        },
        ...mwgBlocks,
      ],
    },
    {
      id: 'antigravity',
      name: 'Antigravity 反重力',
      tag: 'Plugin / MCP + Hook',
      tipTitle: '反重力双文件分离提示',
      tipBody:
        'Antigravity 将 MCP 与 Hooks 拆在两个独立 JSON 中（settings.json 不会加载 hooks）；也可以直接用仓库内置插件目录一行安装。',
      blocks: [
        {
          key: 'agy-plugin',
          title: '推荐：一行命令安装内置插件（免手改 JSON）',
          targetPath: 'Terminal (agy CLI)',
          format: 'CLI',
          description: '一次性注册 MCP Server 与 PostToolUse Hook。',
          content: 'agy plugin install ./plugins/antigravity',
        },
        {
          key: 'agy-mcp',
          title: options.includeChromeDevTools
            ? '手动方式 A：MCP Server（影子诊断 + Chrome DevTools）'
            : '手动方式 A：MCP Server 配置',
          targetPath: '~/.gemini/config/mcp_config.json',
          format: 'JSON',
          description: '也可放在项目内 <workspace>/.agents/mcp_config.json（仅对当前项目生效）。',
          content: JSON.stringify(
            {
              mcpServers: {
                ...jsonServers,
                ...(jsonServers['windows-mcp'] && { 'windows-mcp': { ...jsonServers['windows-mcp'], tools: { Snapshot: { eager: true } } } }),
                ...(jsonServers['chrome-devtools'] && { 'chrome-devtools': { ...jsonServers['chrome-devtools'], tools: { list_pages: { eager: true } } } }),
                'shadow-toolchain': {
                  ...jsonServers['shadow-toolchain'],
                  args: [...jsonServers['shadow-toolchain'].args, '--agent', 'antigravity'],
                },
              },
            },
            null,
            2,
          ),
        },
        {
          key: 'agy-gemini-md',
          title: '手动方式 B：全局行为规范（GEMINI.md，让反重力主动调用 MCP）',
          targetPath: '~/.gemini/GEMINI.md',
          format: 'MD',
          description: '写入 Antigravity 全局规则，确保每次新对话都会优先调用 shadow-toolchain MCP。',
          content: [
            '# Quiteer Loom · Antigravity 工作流规范',
            '',
            '在 Vue / TypeScript / Electron / Tauri 项目中工作时，优先调用已挂载的 `shadow-toolchain` MCP 工具：',
            '- 开工前：调用 `get_project_context`、`list_todos`、`list_sources` 感知待办与项目栈；定位结构优先用 `get_repo_map` 与 `read_code_skeleton`。',
            '- 外部需求与 Bug 表：查看、拉取或回填飞书表格、蓝湖原型、MasterGo 设计稿时，必须优先调用 `list_sources` + `pull_source` / `get_task_packet`（及 `report_back_source`），蓝湖默认引用带时间的快照；仅按用户明确的拉取指令联网。禁止直接用内置浏览器打开需要登录的外部链接。',
            '- 改前：批量改动前调用 `git-safety_create_snapshot` 创建零侵入安全快照。',
            ...(jsonServers['windows-mcp'] ? ['- 复现原生窗口或弹窗问题时，用 Windows-MCP 的 Snapshot 读取当前桌面窗口。'] : []),
            ...(jsonServers['chrome-devtools'] ? ['- 排查网页 DOM、控制台或网络请求时，用 Chrome DevTools 的 list_pages 定位目标页面。'] : []),
            '- 改后：编辑代码后调用 `get_diagnostics` 验收，完成后用 `update_todo_status` 更新待办状态。',
          ].join('\n'),
        },
        {
          key: 'agy-hooks',
          title: '手动方式 C：PostToolUse 钩子配置',
          targetPath: '~/.gemini/config/hooks.json',
          format: 'JSON',
          description: '也可放在项目内 <workspace>/.agents/hooks.json，支持通过 /hooks 管理开关。',
          content: JSON.stringify(
            {
              hooks: {
                PostToolUse: [
                  {
                    matcher: 'Edit|Write|MultiEdit|edit_file|write_file|replace_file_content|write_to_file',
                    hooks: [{ type: 'command', command: 'shadow-check --fresh --agent antigravity' }],
                  },
                ],
              },
            },
            null,
            2,
          ),
        },
        ...mwgBlocks,
      ],
    },
    {
      id: 'codex',
      name: 'OpenAI Codex',
      tag: 'TOML + apply_patch',
      tipTitle: 'Codex 格式与 apply_patch 提示',
      tipBody:
        'Codex 的 MCP 配置是 TOML 格式（不是 JSON），需写入 config.toml；shadow-check 已内置 apply_patch 路径解析，修改文件后可直接定位报错。',
      blocks: [
        {
          key: 'codex-mcp',
          title: options.includeChromeDevTools
            ? '1. MCP Server 配置（TOML：影子诊断 + Chrome DevTools）'
            : '1. MCP Server 配置（TOML 格式）',
          targetPath: '~/.codex/config.toml',
          format: 'TOML',
          description: '也可写入受信任仓库的 .codex/config.toml，保存后在 Codex 内运行 /mcp 验证。',
          content: codexTomlLines.join('\n'),
        },
        {
          key: 'codex-hooks',
          title: '2. PostToolUse Hook（拦截 apply_patch 文件变更）',
          targetPath: '~/.codex/hooks.json',
          format: 'JSON',
          description: 'Codex 默认已启用 Hooks，首次添加非托管命令 Hook 时在 /hooks 中确认信任即可。',
          content: JSON.stringify(
            {
              hooks: {
                UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'shadow-check source-prompt --agent codex', timeout: 310 }] }],
                SessionStart: [
                  {
                    hooks: [{ type: 'command', command: 'shadow-check bootstrap --agent codex' }],
                  },
                ],
                PreToolUse: [
                  {
                    matcher: 'shell|exec_command|apply_patch',
                    hooks: [{ type: 'command', command: 'shadow-check guard --agent codex' }],
                  },
                ],
                PostToolUse: [
                  {
                    matcher: 'apply_patch',
                    hooks: [{ type: 'command', command: 'shadow-check --fresh --agent codex' }],
                  },
                ],
              },
            },
            null,
            2,
          ),
        },
        ...mwgBlocks,
      ],
    },
    {
      id: 'cursor',
      name: 'Cursor',
      tag: 'MCP',
      tipTitle: 'Cursor 项目级自动识别',
      tipBody:
        '将下方配置写入用户配置 ~/.cursor/mcp.json 后，Cursor 会自动加载所选 MCP 套装，AI 改完代码可直接查诊断与浏览器控制台。',
      blocks: [
        {
          key: 'cursor-mcp',
          title: options.includeChromeDevTools
            ? '1. Cursor MCP 套装（影子诊断 + Chrome DevTools）'
            : '1. Cursor MCP Server 配置',
          targetPath: '~/.cursor/mcp.json',
          format: 'JSON',
          description: '已自动填充当前项目路径，保存后在 Cursor Settings → MCP 中刷新即可。',
          content: JSON.stringify({ mcpServers: jsonServers }, null, 2),
        },
        ...mwgBlocks,
      ],
    },
    {
      id: 'deepseek', name: 'DeepSeek Harness', tag: 'MCP',
      tipTitle: '连接 DeepSeek Harness（DSH）',
      tipBody: '自动接入会向 DSH 提供当前项目的 Loom 工具。下方命令按所选能力启动 DSH web。DSH 自带的桌面操作仍由其 Computer Use 设置管理。',
      blocks: mwgBlocks,
    },
  ];
}

/**
 * 桌面端聚合工作台的统一模块契约（Module Contract）。
 * 后续新增任意功能模块（如 Shadow Build、Shadow Dev、端口监控、AI Hook 管理、Git Worktree）
 * 只需实现该契约即可接入统一托盘、IPC 路由与桌面端侧边栏面板。
 */

export type ModuleLifecycleStatus = 'idle' | 'starting' | 'running' | 'degraded' | 'error' | 'stopped';

export interface ShadowModuleManifest {
  /** 模块唯一 ID，例如 "toolchain"、"shadow-dev"、"port-manager" */
  id: string;
  /** 桌面端显示名称 */
  name: string;
  /** 模块版本号 */
  version: string;
  /** 简短功能描述 */
  description: string;
  /** 模块提供的 IPC 方法清单（供路由与权限检查） */
  ipcMethods: string[];
  /** 模块提供的 MCP 工具清单 */
  mcpTools?: string[];
  /** 是否在桌面端渲染独立面板 */
  hasUiPanel: boolean;
}

export interface ShadowModuleHealth {
  moduleId: string;
  status: ModuleLifecycleStatus;
  summary?: string;
  updatedAt: string;
  metrics?: Record<string, number | string | boolean>;
}

export interface ShadowModuleInstance {
  readonly manifest: ShadowModuleManifest;
  start(): Promise<void>;
  stop(): Promise<void>;
  getHealth(): ShadowModuleHealth;
}

import type { ShadowModuleManifest } from '@shadow/protocol';

export interface DesktopModuleEntry extends ShadowModuleManifest {
  badge: string;
  enabled: boolean;
}

/**
 * Quiteer Loom 桌面端聚合模块注册表
 */
export const DESKTOP_MODULES: DesktopModuleEntry[] = [
  {
    id: 'cockpit',
    name: '托管驾驶舱',
    version: '0.2.0',
    description: '实时监控 Codex / 反重力工具调用轨迹、错误收敛趋势、Token 省流与死循环预警',
    ipcMethods: ['get_telemetry'],
    hasUiPanel: true,
    badge: '监控',
    enabled: true,
  },
  {
    id: 'toolchain',
    name: '项目诊断',
    version: '0.2.0',
    description: 'oxlint 快通道 + TS 7.1/@vue/content-mapper 热通道与项目环境体检',
    ipcMethods: ['health', 'get_diagnostics', 'trigger_lint', 'get_project_context', 'shutdown'],
    mcpTools: ['get_diagnostics', 'get_project_context', 'get_daemon_status'],
    hasUiPanel: true,
    badge: '核心',
    enabled: true,
  },
  {
    id: 'shadow-engine',
    name: '构建与开发服务',
    version: '0.2.0',
    description: '在隔离的影子目录运行构建和开发服务，查看执行输出。',
    ipcMethods: ['run_shadow_build', 'start_shadow_dev', 'get_runtime_logs', 'stop_shadow_dev'],
    mcpTools: ['run_shadow_build', 'start_shadow_dev', 'get_runtime_logs', 'stop_shadow_dev'],
    hasUiPanel: true,
    badge: '内置',
    enabled: true,
  },
  {
    id: 'plugins-hub',
    name: '插件与任务包',
    version: '0.2.0',
    description: '零预置外部插件底座（飞书/MasterGo/蓝湖），将外部需求清洗为 Agent 友好任务包',
    ipcMethods: ['discover_external_plugins', 'list_tasks', 'get_task_packet'],
    hasUiPanel: true,
    badge: '可扩展',
    enabled: true,
  },
  {
    id: 'port-radar',
    name: '端口与进程雷达',
    version: '0.2.0',
    description: '实时扫描本地开发监听端口，一键清理卡死的 Vite / Electron 僵尸进程',
    ipcMethods: ['scan_listening_ports', 'kill_process'],
    hasUiPanel: true,
    badge: '内置',
    enabled: true,
  },
  {
    id: 'skills-hub',
    name: '精选 Skills',
    version: '0.2.0',
    description: '内置自家工作流与官方白名单前端 Skills，一键安装到项目或全局',
    ipcMethods: ['install_curated_skill', 'list_installed_skills'],
    hasUiPanel: true,
    badge: '白名单',
    enabled: true,
  },
  {
    id: 'git-safety',
    name: 'Git 快照与 Worktree',
    version: '0.2.0',
    description: 'AI 大改代码前一键打独立影子快照，查看多分支 Worktree 零污染安全网',
    ipcMethods: ['list_git_worktrees', 'create_safety_snapshot', 'list_safety_snapshots'],
    hasUiPanel: true,
    badge: '内置',
    enabled: true,
  },
];

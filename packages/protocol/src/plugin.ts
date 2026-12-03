/**
 * Quiteer Loom 外部业务插件契约（零预置 · 按需挂载）
 * 适用于飞书 Bug 表、MasterGo 设计稿、蓝湖原型、Jira、Figma 等任意外部数据源。
 * 所有插件均安装在用户全局 ~/.config/quiteer-loom/plugins/<plugin-id>/，
 * 凭据隔离在 ~/.config/quiteer-loom/secrets/，绝不污染宿主项目仓库。
 */

export type QuiteerPluginKind = 'bug-tracker' | 'design' | 'prototype' | 'custom';

export interface QuiteerPluginManifest {
  /** 插件唯一 ID，例如 "quiteer-plugin-feishu-bugs" */
  id: string;
  /** 桌面端侧边栏/卡片显示名称 */
  name: string;
  version: string;
  kind: QuiteerPluginKind;
  description: string;
  /** 插件可执行入口或 JS 模块路径 */
  entry: string;
  /** 插件声明需要的凭据键名（仅存用户级 secrets 目录，绝不暴露给 Agent） */
  credentialsKeys?: string[];
  /** 插件支持的标准生命周期能力 */
  capabilities: {
    pull: boolean;
    materialize: boolean;
    reportBack?: boolean;
    reportBackBatch?: boolean;
    hasCustomView?: boolean;
  };
}

export type TaskPacketKind = 'bug' | 'ui' | 'requirement' | 'refactor';

/**
 * 统一 Agent 友好任务包（落盘于 ~/.cache/shadow-toolchain/<hash>/tasks/<taskId>/）
 * 无论来源是飞书、MasterGo 还是蓝湖，均清洗为极简 task.md + 本地免鉴权截图 + 可选精简 DSL。
 */
export interface AgentTaskPacket {
  taskId: string;
  sourcePlugin: string;
  title: string;
  kind: TaskPacketKind;
  summaryMdPath: string;
  designDslPath?: string;
  /** 已由插件提前下载到本地影子目录的截图绝对路径（Agent 可直接读图） */
  assets: string[];
  createdAt: string;
  estimatedTokens: number;
  compactText: string;
}

export interface TaskPacketListItem {
  taskId: string;
  sourcePlugin: string;
  title: string;
  kind: TaskPacketKind;
  assetCount: number;
  hasDesignDsl: boolean;
  estimatedTokens: number;
  createdAt: string;
}

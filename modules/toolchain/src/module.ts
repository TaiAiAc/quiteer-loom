import type {
  ShadowModuleHealth,
  ShadowModuleInstance,
  ShadowModuleManifest,
} from '@shadow/protocol';
import { ShadowToolchainDaemon, type DaemonOptions } from './daemon/daemon.js';

export const TOOLCHAIN_MODULE_MANIFEST: ShadowModuleManifest = {
  id: 'toolchain',
  name: 'AI 影子工具链',
  version: '0.2.0',
  description: '零侵入 oxlint 快通道 + TS 7.1/@vue/content-mapper 热通道与统一诊断池',
  ipcMethods: [
    'health',
    'get_diagnostics',
    'trigger_lint',
    'run_shadow_build',
    'start_shadow_dev',
    'stop_shadow_dev',
    'get_runtime_logs',
    'shutdown',
  ],
  mcpTools: [
    'get_diagnostics',
    'get_daemon_status',
    'run_shadow_build',
    'start_shadow_dev',
    'stop_shadow_dev',
    'get_runtime_logs',
  ],
  hasUiPanel: true,
};

/**
 * 将 ShadowToolchainDaemon 封装为符合 Quiteer Loom 统一契约的第一个标准模块。
 */
export class ToolchainModule implements ShadowModuleInstance {
  public readonly manifest = TOOLCHAIN_MODULE_MANIFEST;
  public readonly daemon: ShadowToolchainDaemon;

  constructor(options: DaemonOptions) {
    this.daemon = new ShadowToolchainDaemon(options);
  }

  public async start(): Promise<void> {
    await this.daemon.start();
  }

  public async stop(): Promise<void> {
    await this.daemon.stop();
  }

  public getHealth(): ShadowModuleHealth {
    const h = this.daemon.getHealth();
    const lintOk = h.engines.lint.status === 'ready' || h.engines.lint.status === 'running';
    const tsFallback = h.engines.typecheck.status === 'fallback';
    return {
      moduleId: this.manifest.id,
      status: tsFallback ? 'degraded' : lintOk ? 'running' : 'idle',
      summary: `${h.summary.errorCount} errors, ${h.summary.warningCount} warnings`,
      updatedAt: new Date().toISOString(),
      metrics: {
        errorCount: h.summary.errorCount,
        warningCount: h.summary.warningCount,
        totalFiles: h.summary.totalFiles,
        uptimeMs: h.uptimeMs,
      },
    };
  }
}

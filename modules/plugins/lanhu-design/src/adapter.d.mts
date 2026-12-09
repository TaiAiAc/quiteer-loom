import type { PluginDoctorCheck, PluginRuntimeContext } from '@shadow/protocol';
import type { BrowserContext } from 'playwright-core';

export function applyLanhuCredentials(context: BrowserContext, url: URL, ctx: PluginRuntimeContext): Promise<void>;
export function doctor(
  ctx: PluginRuntimeContext,
  addresses: string[],
  hasSession: (address: string) => boolean,
  cooldownFor: (address: string) => number,
): PluginDoctorCheck[];

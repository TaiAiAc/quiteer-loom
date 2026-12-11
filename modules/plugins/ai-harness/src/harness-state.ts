import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const harnessDir = () => path.join(os.homedir(), '.config', 'quiteer-loom', 'harness');
export const harnessStateFile = () => path.join(harnessDir(), 'state.json');
export interface Contribution {
  tools: string[];
  skills: readonly { name: string; description: string; instructions: string }[];
  server?: { command: string; args: string[] };
}
export interface HarnessState { enabled: boolean; project: string; disabled?: string[]; binary?: string; contributions?: Record<string, Contribution> }

export function readHarnessState(): HarnessState {
  const state = JSON.parse(fs.readFileSync(harnessStateFile(), 'utf8'));
  if (typeof state.enabled !== 'boolean' || typeof state.project !== 'string'
    || (state.disabled !== undefined && (!Array.isArray(state.disabled) || !state.disabled.every((item: unknown) => typeof item === 'string')))) throw new Error('自动接入设置损坏。');
  return state;
}

export function activeHarnessProject(): string {
  try {
    const state = readHarnessState();
    return state.enabled ? state.project : '';
  } catch { return ''; }
}

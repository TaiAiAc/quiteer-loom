import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { PluginDoctorCheck, PluginRuntimeContext } from '@shadow/protocol';
import type { BrowserContext } from 'playwright-core';
import { lanhuCooldown, lanhuSnapshots } from './lanhu-policy.mjs';

export function migrateSnapshots(projectDir: string): void {
  const legacy = path.join(projectDir, 'lanhu-snapshots');
  const oldRoot = fs.lstatSync(legacy, { throwIfNoEntry: false });
  if (!oldRoot) return;
  const destination = lanhuSnapshots(projectDir);
  if (!oldRoot.isDirectory() || oldRoot.isSymbolicLink() || fs.existsSync(destination)) {
    throw new Error('蓝湖快照无法迁移，请检查旧目录和插件缓存。');
  }
  const pending = [legacy];
  for (let entry = pending.pop(); entry !== undefined; entry = pending.pop()) {
    const stat = fs.lstatSync(entry);
    if (stat.isSymbolicLink() || (!stat.isDirectory() && (!stat.isFile() || stat.nlink !== 1))) {
      throw new Error('蓝湖旧缓存含有无法安全迁移的文件。');
    }
    if (stat.isDirectory()) for (const child of fs.readdirSync(entry)) pending.push(path.join(entry, child));
  }
  fs.renameSync(legacy, destination);
}

function credentials(config: PluginRuntimeContext['config']): Array<{ name: string; value: string }> {
  const cookie = typeof config.cookie === 'string' ? config.cookie.trim() : '';
  const token = typeof config.token === 'string' ? config.token.trim() : '';
  const tokenName = typeof config.tokenCookieName === 'string' ? config.tokenCookieName.trim() : '';
  const pairs = new Map<string, string>();
  const add = (name: string, value: string) => {
    if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name) || !/^[\x21-\x3a\x3c-\x7e]+$/.test(value)) {
      throw new Error('蓝湖 Cookie 或 Token 格式无效。');
    }
    pairs.set(name, value);
  };
  for (const entry of cookie.split(';').map(part => part.trim()).filter(Boolean)) {
    const separator = entry.indexOf('=');
    if (separator < 1) throw new Error('蓝湖 Cookie 格式无效。');
    add(entry.slice(0, separator).trim(), entry.slice(separator + 1).trim());
  }
  if (token) add(tokenName, token);
  return [...pairs].map(([name, value]) => ({ name, value }));
}

export async function applyLanhuCredentials(context: BrowserContext, url: URL, ctx: PluginRuntimeContext): Promise<void> {
  const cookies = credentials(ctx.config);
  if (!cookies.length) return;
  if (url.protocol !== 'https:') throw new Error('蓝湖插件凭据要求 HTTPS 来源。');
  try {
    await context.addCookies(cookies.map(cookie => ({
      ...cookie, url: url.origin + '/', secure: true, httpOnly: true, sameSite: 'Lax',
    })));
  } catch {
    throw new Error('蓝湖插件凭据无法应用，请检查 Cookie 设置。');
  }
}

export function doctor(ctx: PluginRuntimeContext, addresses: string[], hasSession: (address: string) => boolean): PluginDoctorCheck[] {
  let credential: PluginDoctorCheck;
  try {
    const configured = credentials(ctx.config).length > 0;
    const session = addresses.some(hasSession);
    credential = {
      key: 'credentials', label: '蓝湖凭据', status: configured || session ? 'pass' : 'warn',
      detail: configured ? '已配置插件凭据。' : session ? '存在已保存的浏览器会话。' : '未配置插件凭据或浏览器会话，仍可读取公开原型。',
    };
  } catch {
    credential = { key: 'credentials', label: '蓝湖凭据', status: 'fail', detail: '蓝湖 Cookie 格式有误，或 Token 缺少有效的 Cookie 名称。' };
  }
  const probe = path.join(ctx.cachePath, '.doctor-' + randomUUID());
  let writable = false;
  try {
    fs.writeFileSync(probe, '', { flag: 'wx', mode: 0o600 });
    fs.unlinkSync(probe);
    writable = true;
  } catch { /* Report the write or cleanup failure in the check. */ }
  const cache: PluginDoctorCheck = { key: 'cache', label: '外置缓存可写性', status: writable ? 'pass' : 'fail' };
  let cooldown: PluginDoctorCheck = { key: 'cooldown', label: '蓝湖限流冷却', status: 'pass' };
  try {
    const until = addresses.reduce((latest, address) => Math.max(latest, lanhuCooldown(address)), 0);
    if (until > Date.now()) cooldown = { ...cooldown, status: 'warn', detail: '可重试时间 ' + new Date(until).toISOString() };
  } catch {
    cooldown = { ...cooldown, status: 'fail', detail: '蓝湖冷却记录无法读取。' };
  }
  return [credential, cache, cooldown];
}

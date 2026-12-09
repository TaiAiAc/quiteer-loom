import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { openSystemBrowser, TASK_MEMBER_NAME_SCOPE, TASK_V2_SCOPES } from './auth.mjs';
import { ensureLarkCli, findLarkCli } from './install-lark-cli.mjs';

const managedConfig = path.join(os.homedir(), '.config', 'quiteer-loom', 'lark-cli');

function cliEnvironment() {
  const env = { ...process.env };
  // Reuse a configured profile. Fresh installations stay outside the host project.
  if (!env.LARKSUITE_CLI_CONFIG_DIR && (fs.existsSync(path.join(managedConfig, 'config.json'))
    || !fs.existsSync(path.join(os.homedir(), '.lark-cli', 'config.json')))) {
    env.LARKSUITE_CLI_CONFIG_DIR = managedConfig;
  }
  return env;
}

function cliError(err, stdout, stderr, isApiCall = false) {
  if (err.code === 'ENOENT') return Object.assign(new Error('请点击「绑定飞书」安装飞书 CLI。'), { code: 'cli_missing' });
  if (err.killed) return new Error('等待飞书 CLI 响应超时。');
  // Never echo the command line, device code or raw CLI diagnostics.
  for (const output of [stderr, stdout]) {
    try {
      const start = output.search(/^\s*\{/m);
      if (start < 0) continue;
      const detail = JSON.parse(output.slice(start, output.lastIndexOf('}') + 1));
      const code = detail.error?.subtype || detail.error?.type || detail.code;
      const apiCode = Number(detail.error?.code ?? detail.code);
      if (isApiCall && Number.isInteger(apiCode) && apiCode !== 0) {
        return Object.assign(new Error(`飞书 API 返回错误（${apiCode}）。`), { code: apiCode });
      }
      const reason = String(detail.error?.message || detail.msg || '');
      const message = /expired|过期/i.test(code + ' ' + reason) ? '飞书授权已过期，请重新绑定。'
        : /denied|refused|cancel|拒绝/i.test(reason) ? '飞书授权已取消或未获批准，可以重新绑定。'
        : /scope|permission|forbidden|AccessDenied|权限/i.test(reason) ? '当前飞书账号或应用缺少此操作的权限，请确认表格或文档权限并重新授权。'
        : `飞书操作失败（${code || err.code}），请检查连接和表格或文档权限后重试。`;
      return Object.assign(new Error(message), { code });
    } catch {
      // Native errors can be unstructured.
    }
  }
  return new Error(`飞书组件执行失败（${err.code}）。请检查网络、飞书授权和表格或文档权限。`);
}

export async function runLarkCli(args, { timeout = 60_000, signal, cwd, input, onStderr } = {}) {
  const binary = await findLarkCli();
  if (!binary) throw cliError({ code: 'ENOENT' });
  return new Promise((resolve, reject) => {
    const env = cliEnvironment();
    if (cwd) Object.assign(env, { TMP: cwd, TEMP: cwd, TMPDIR: cwd });
    const child = execFile(binary, args, {
      cwd, env, timeout, signal, windowsHide: true, maxBuffer: 32 * 1024 * 1024,
    }, (error, stdout, stderr) => {
      if (error) reject(cliError(error, stdout, stderr, args[0] === 'api'));
      else resolve(stdout);
    });
    if (onStderr) createInterface({ input: child.stderr }).on('line', onStderr);
    child.stdin.on('error', () => {}); // Early exits are reported by the callback.
    child.stdin.end(input);
  });
}

export async function getLarkCliStatus(run = runLarkCli) {
  try {
    const state = JSON.parse(await run(['whoami', '--as', 'user'], { timeout: 12_000 }));
    const loggedIn = state.identity === 'user' && state.available === true;
    return { loggedIn, configured: Boolean(state.appId), cliInstalled: true,
      authMode: loggedIn ? 'lark-cli' : null, userName: loggedIn ? state.onBehalfOf?.userName : null,
      tokenStatus: state.tokenStatus };
  } catch (error) {
    if (error.code === 'not_configured' || error.code === 'cli_missing') {
      return { loggedIn: false, configured: false, cliInstalled: error.code !== 'cli_missing' };
    }
    throw error;
  }
}

export function verificationLink(raw) {
  try {
    const url = new URL(raw);
    if (url.protocol === 'https:' && !url.username && !url.password && !url.port
      && /(^|\.)(feishu\.cn|larksuite\.com|larkoffice\.com)$/.test(url.hostname)) return raw;
  } catch {
    // Ignore non-URL progress lines from config init.
  }
  return null;
}

async function showVerification(stage, url, { progress, run, openBrowser }) {
  if (!verificationLink(url)) throw new Error('飞书未返回可用的授权地址，请重试。');
  progress({ stage, url });
  if (openBrowser) {
    const browser = openSystemBrowser(url);
    browser.on('error', () => {}); // The user can scan the code or copy the link.
    browser.unref();
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quiteer-feishu-qr-'));
  try {
    await run(['auth', 'qrcode', url, '--output', 'login.png'], { cwd: dir, timeout: 5000 });
    const image = fs.readFileSync(path.join(dir, 'login.png'));
    progress({ stage, url, qr: `data:image/png;base64,${image.toString('base64')}` });
  } catch {
    // The verification link remains usable if QR generation fails.
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

export async function loginWithLarkCli({
  run = runLarkCli, install = ensureLarkCli, progress = () => {}, openBrowser = true,
} = {}) {
  const options = { run, progress, openBrowser };
  let state = await getLarkCliStatus(run);
  if (!state.cliInstalled) {
    progress({ stage: 'install' });
    await install();
    state = await getLarkCliStatus(run);
  }
  if (!state.configured) {
    progress({ stage: 'setup' });
    let presented;
    try {
      await run(['config', 'init', '--new', '--brand', 'feishu', '--lang', 'zh'], {
        timeout: 600_000,
        onStderr(line) {
          const url = verificationLink(line.trim());
          if (url && !presented) presented = showVerification('setup', url, options);
        },
      });
    } finally { await presented; }
  }
  progress({ stage: 'authorize' });
  const grant = JSON.parse(await run(['auth', 'login', '--scope',
    `bitable:app sheets:spreadsheet wiki:wiki:readonly docx:document:readonly drive:file:download offline_access ${TASK_V2_SCOPES} ${TASK_MEMBER_NAME_SCOPE}`, '--no-wait', '--json']));
  if (!grant.device_code) throw new Error('飞书未发起个人授权，请重新绑定。');
  await showVerification('authorize', grant.verification_url, options);
  const timeout = Math.min(1800, Math.max(60, Number(grant.expires_in) || 600)) * 1000 + 10_000;
  await run(['auth', 'login', '--device-code', grant.device_code, '--json'], { timeout });
  const result = await getLarkCliStatus(run);
  if (!result.loggedIn) throw new Error('个人授权尚未完成，请重新绑定飞书。');
  return result;
}

export async function logoutLarkCli(run = runLarkCli) {
  if ((await getLarkCliStatus(run)).configured) await run(['auth', 'logout', '--json']);
}

export async function larkRequest(method, apiPath, { params, body, output, cwd, signal, timeout } = {}, run = runLarkCli) {
  const args = ['api', method, apiPath, '--as', 'user'];
  if (params) args.push('--params', JSON.stringify(params));
  if (body) args.push('--data', '-');
  if (output) args.push('--output', output);
  const stdout = await run(args, { cwd, signal, timeout, input: body && JSON.stringify(body) });
  if (output) return;
  const result = JSON.parse(stdout);
  if (result.ok === false || (result.code != null && result.code !== 0)) {
    const code = result.error?.code ?? result.code ?? result.error?.subtype ?? result.error?.type;
    throw Object.assign(new Error(`飞书 API 返回错误（${code ?? 'unknown'}）：${result.error?.message || result.msg || '请求失败'}`), { code });
  }
  return result.data ?? result;
}

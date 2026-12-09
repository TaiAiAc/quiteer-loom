import { readSecrets, requestTenantAccessToken } from './auth.mjs';
import { getCliInstallation, findLarkCli } from './install-lark-cli.mjs';
import { getLarkCliStatus, larkRequest, runLarkCli } from './lark-cli-adapter.mjs';

const userInfo = '/open-apis/authen/v1/user_info';
const pluginId = 'quiteer-plugin-feishu-tables';
const configure = (key, value) => `loom plugin config set ${pluginId} --key ${key} --value "${value}"`;
const login = 'shadow-check feishu login';

export function workspaceCredentials(config = {}) {
  const mode = config.AUTH_MODE?.trim() || 'auto';
  const userToken = config.FEISHU_USER_TOKEN?.trim();
  const appId = config.FEISHU_APP_ID?.trim();
  const appSecret = config.FEISHU_APP_SECRET?.trim();
  if (mode === 'auto') {
    if (userToken) return { mode: 'oauth', userToken };
    if (appId || appSecret) return { mode: 'self-built', appId, appSecret };
    return { mode };
  }
  if (mode === 'oauth') return { mode, userToken };
  if (mode === 'self-built') return { mode, appId, appSecret };
  return { mode };
}

export function tenantCredentials(credentials, saved) {
  if (credentials.appId || credentials.appSecret) return credentials;
  return {
    appId: saved.appId || process.env.QUITEER_FEISHU_APP_ID,
    appSecret: saved.appSecret || process.env.QUITEER_FEISHU_APP_SECRET,
  };
}

function credentialCheck(credentials, saved, cli) {
  const { mode } = credentials;
  if (mode === 'self-built') {
    const { appId, appSecret } = tenantCredentials(credentials, saved);
    if (!appId || !appSecret) return {
      detail: '自建应用需要 App ID 和 App Secret。',
      installCmd: !appId ? configure('FEISHU_APP_ID', 'YOUR_APP_ID') : configure('FEISHU_APP_SECRET', 'YOUR_APP_SECRET'),
    };
    return { appId, appSecret, installCmd: login + ' --mode self-built' };
  }
  if (mode === 'oauth') {
    const userToken = credentials.userToken ||
      ((!saved.expiresAt || Number(saved.expiresAt) > Date.now()) && saved.accessToken);
    const installCmd = credentials.userToken
      ? configure('FEISHU_USER_TOKEN', 'YOUR_USER_ACCESS_TOKEN') : login + ' --mode oauth';
    if (!userToken) return { detail: '缺少有效飞书用户令牌，请重新授权或配置 User Access Token。', installCmd };
    return { userToken, installCmd };
  }
  if (mode === 'lark-cli') return cli?.loggedIn ? { cli: true, installCmd: login } : {
    detail: '飞书 CLI 尚无可用的个人授权。', installCmd: login,
  };
  return { detail: '授权模式无效。', installCmd: configure('AUTH_MODE', 'auto') };
}

export async function doctor({ config, cachePath, signal }, {
  installation = getCliInstallation, cliStatus = getLarkCliStatus, cliRequest = larkRequest,
  savedSecrets = readSecrets, fetchImpl = fetch, cliExecutable = findLarkCli,
} = {}) {
  const saved = savedSecrets();
  const credentials = workspaceCredentials(config);
  const run = (args, options) => runLarkCli(args, { ...options, cwd: cachePath, signal });
  const binary = await installation().catch(() => null);
  const cliAvailable = Boolean(binary && await cliExecutable());
  const cli = cliAvailable && ['auto', 'lark-cli'].includes(credentials.mode)
    ? await cliStatus(run).catch(() => null) : null;
  if (credentials.mode === 'auto') {
    credentials.mode = cli?.loggedIn ? 'lark-cli'
      : saved.accessToken ? 'oauth' : saved.authMode === 'self-built' ? 'self-built' : 'lark-cli';
  }
  const cliRequired = credentials.mode === 'lark-cli';
  const checks = [{ key: 'node', label: 'Node.js', status: 'pass', version: process.versions.node }, {
    key: 'lark-cli', label: '飞书 CLI', status: cliAvailable ? 'pass' : cliRequired ? 'fail' : 'warn',
    ...(cliAvailable && /^v?\d+\.\d+\.\d+$/.test(binary.version) ? { version: binary.version } : {}),
    ...(!cliAvailable && { detail: '未找到兼容的飞书 CLI。', installCmd: 'shadow-check feishu install' }),
  }];
  const auth = credentialCheck(credentials, saved, cli);
  checks.push({
    key: 'credentials', label: '飞书凭据', status: auth.detail ? 'fail' : 'pass',
    ...(auth.detail && { detail: auth.detail, installCmd: auth.installCmd }),
  });

  const timeout = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
  try {
    if (auth.cli) {
      await cliRequest('GET', userInfo, { cwd: cachePath, signal: timeout, timeout: 10_000 });
    } else if (auth.appId) {
      await requestTenantAccessToken(auth, { signal: timeout, fetchImpl });
    } else {
      const response = await fetchImpl(new URL(auth.userToken ? userInfo : '/', 'https://open.feishu.cn'), {
        method: auth.userToken ? 'GET' : 'HEAD', signal: timeout,
        redirect: auth.userToken ? 'error' : 'manual', ...(auth.userToken && { headers: { Authorization: `Bearer ${auth.userToken}` } }),
      });
      if (auth.userToken ? !response.ok || (await response.json()).code !== 0 : response.status >= 500) {
        throw new Error('Feishu responded with an error.');
      }
    }
    checks.push({ key: 'connectivity', label: '飞书连通性', status: 'pass' });
  } catch {
    signal.throwIfAborted();
    checks.push({ key: 'connectivity', label: '飞书连通性', status: 'fail',
      detail: '飞书接口请求失败，请检查网络与当前授权。', installCmd: auth.installCmd });
  }
  return checks;
}

import { readSecrets, resolveUserAccessToken } from './auth.mjs';
import { larkRequest } from './lark-cli-adapter.mjs';

const base = 'https://open.feishu.cn';

export function taskApiError(code, message, status) {
  const apiCode = Number(code) || undefined;
  const reason = String(code ?? '') + ' ' + String(message ?? '');
  if ([99991672, 99991676, 99991679].includes(apiCode)
      || /scope|missing.permission/i.test(reason)) {
    return Object.assign(new Error('飞书任务权限不足，请重新扫码补授权。若仍失败，请检查飞书应用是否已开通 Task v2 权限。'),
      { code: 'FEISHU_TASK_SCOPE_REQUIRED', apiCode });
  }
  if ([99991661, 99991663, 99991668, 99991677].includes(apiCode) || status === 401
      || /not_configured|cli_missing|unauthenticated|expired|login.required|not logged in|no.user.token|未登录|未绑定|重新绑定|重新扫码登录/i.test(reason)) {
    return Object.assign(new Error('飞书个人授权不可用，请重新扫码登录。'),
      { code: 'FEISHU_TASK_AUTH_REQUIRED', apiCode });
  }
  return Object.assign(new Error(`飞书任务请求失败（${apiCode ?? status ?? '连接或响应异常'}）。`),
    { code: apiCode || status ? 'FEISHU_TASK_API_ERROR' : 'FEISHU_TASK_UNAVAILABLE', apiCode });
}

export function createTaskRequest({
  fetchImpl = fetch, cliRequest = larkRequest, secretsPath, apiBase = base,
  userToken = resolveUserAccessToken,
} = {}) {
  const localUser = Boolean(readSecrets(secretsPath).accessToken);
  const taskSignal = AbortSignal.timeout(40_000);
  let token;
  return async (method, route, { params, body, signal = taskSignal } = {}) => {
    const apiPath = route === '/open-apis/contact/v3/users/basic_batch' ? route : '/open-apis/task/v2/' + route;
    let status;
    try {
      if (!localUser) return await cliRequest(method, apiPath, { params, body, signal, timeout: 12_000 });
      token ??= await userToken(secretsPath, apiBase);
      const url = new URL(apiPath, apiBase);
      if (params) url.search = new URLSearchParams(params);
      const response = await fetchImpl(url, { method, redirect: 'error',
        signal,
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: body && JSON.stringify(body) });
      status = response.status;
      const envelope = await response.json();
      if (!response.ok || envelope.code !== 0) throw Object.assign(new Error(envelope.msg), { code: envelope.code });
      return envelope.data;
    } catch (error) {
      throw taskApiError(error.code, error.message, status && status >= 400 ? status : undefined);
    }
  };
}

import assert from 'node:assert/strict';
import test from 'node:test';
import { doctor, workspaceCredentials } from './runtime.mjs';

const fixtures = {
  installation: async () => null,
  savedSecrets: () => ({}),
  fetchImpl: async () => new Response(null, { status: 204 }),
};
const context = config => ({ config, signal: new AbortController().signal });
const check = (checks, key) => checks.find(item => item.key === key);

test('doctor provides copyable commands and checks connectivity without credentials', async () => {
  const checks = await doctor(context({}), fixtures);
  assert.equal(check(checks, 'lark-cli').status, 'fail');
  assert.equal(check(checks, 'lark-cli').installCmd, 'shadow-check feishu install');
  assert.equal(check(checks, 'credentials').status, 'fail');
  assert.equal(check(checks, 'credentials').installCmd, 'shadow-check feishu login');
  assert.equal(check(checks, 'connectivity').status, 'pass');
});

test('doctor checks scoped self-built credentials without saving or returning secrets', async () => {
  const credentials = { FEISHU_APP_ID: 'private-id', FEISHU_APP_SECRET: 'private-secret' };
  const checks = await doctor(context(credentials), {
    ...fixtures,
    fetchImpl: async (url, options) => {
      assert.match(String(url), /tenant_access_token\/internal$/);
      assert.equal(options.method, 'POST');
      assert.deepEqual(JSON.parse(options.body), { app_id: 'private-id', app_secret: 'private-secret' });
      return Response.json({ code: 0, tenant_access_token: 'private-token' });
    },
  });
  assert.equal(check(checks, 'lark-cli').status, 'warn');
  assert.equal(check(checks, 'credentials').status, 'pass');
  assert.equal(check(checks, 'connectivity').status, 'pass');
  assert.doesNotMatch(JSON.stringify(checks), /private-/);
});

test('doctor probes an explicit User Token with a read-only request and suppresses upstream errors', async () => {
  const checks = await doctor(context({ FEISHU_USER_TOKEN: 'private-token' }), {
    ...fixtures,
    fetchImpl: async (url, options) => {
      assert.match(String(url), /authen\/v1\/user_info$/);
      assert.equal(options.method, 'GET');
      assert.equal(options.headers.Authorization, 'Bearer private-token');
      throw new Error('private-token');
    },
  });
  assert.equal(check(checks, 'connectivity').status, 'fail');
  assert.match(check(checks, 'connectivity').installCmd, /FEISHU_USER_TOKEN/);
  assert.doesNotMatch(JSON.stringify(checks), /private-token/);
  assert.deepEqual(workspaceCredentials({ AUTH_MODE: 'lark-cli', FEISHU_USER_TOKEN: 'private-token' }), { mode: 'lark-cli' });
});

test('doctor reuses a signed-in CLI and checks user API connectivity without installing', async () => {
  const checks = await doctor(context({}), {
    ...fixtures,
    installation: async () => ({ source: 'managed' }),
    cliExecutable: async () => 'fixture-cli',
    cliStatus: async () => ({ loggedIn: true }),
    cliRequest: async (method, route) => {
      assert.equal(method, 'GET');
      assert.match(route, /user_info$/);
    },
    fetchImpl: async () => { throw new Error('unexpected fetch'); },
  });
  assert.ok(checks.every(item => item.status === 'pass'));
});

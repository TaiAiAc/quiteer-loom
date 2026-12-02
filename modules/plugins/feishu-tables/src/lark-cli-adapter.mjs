import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

function runLarkCli(args, timeoutMs = 30000) {
  const isWin = process.platform === 'win32';
  const cmd = isWin ? 'cmd.exe' : 'lark-cli';
  const cmdArgs = isWin ? ['/d', '/c', 'lark-cli', ...args] : args;
  return execFileAsync(cmd, cmdArgs, {
    timeout: timeoutMs,
    windowsHide: true,
    maxBuffer: 16 * 1024 * 1024,
  });
}

export async function isLarkCliAvailable() {
  try {
    await runLarkCli(['--version'], 5000);
    return true;
  } catch {
    return false;
  }
}

export async function getLarkCliStatus() {
  try {
    const { stdout } = await runLarkCli(['whoami'], 10000);
    const data = JSON.parse(stdout.trim());
    const loggedIn = Boolean(data?.available);
    return {
      loggedIn,
      authMode: loggedIn ? 'lark-cli' : null,
      userName: loggedIn ? data?.onBehalfOf?.userName || '飞书用户' : null,
      appId: data?.appId || null,
      tokenStatus: data?.tokenStatus || null,
    };
  } catch {
    return null;
  }
}

export async function loginWithLarkCli() {
  const available = await isLarkCliAvailable();
  if (!available) {
    throw new Error('未检测到本地 lark-cli，请先安装飞书 CLI（npm i -g @larksuite/cli）后再扫码授权');
  }
  await runLarkCli(['auth', 'login'], 180000);
  const status = await getLarkCliStatus();
  if (!status?.loggedIn) {
    throw new Error('lark-cli 扫码授权未完成，请重试');
  }
  return status;
}

export async function logoutLarkCli() {
  try {
    await runLarkCli(['auth', 'logout'], 10000);
  } catch {
    // ignore if already logged out or not installed
  }
}

function parseLarkApiJson(stdout) {
  const trimmed = stdout.trim();
  if (!trimmed) return {};
  const parsed = JSON.parse(trimmed);
  if (typeof parsed.code === 'number' && parsed.code !== 0) {
    throw new Error(`lark-cli API 错误 (${parsed.code}): ${parsed.msg || '未知错误'}`);
  }
  return parsed;
}

export async function fetchBitableRecordsViaLarkCli(parsed) {
  const apiPath = `/open-apis/bitable/v1/apps/${parsed.appToken}/tables/${parsed.tableId}/records`;
  const args = ['api', 'GET', apiPath, '--json', '--page-all'];
  if (parsed.viewId) {
    args.push('--params', JSON.stringify({ view_id: parsed.viewId }));
  }
  const { stdout } = await runLarkCli(args, 60000);
  const res = parseLarkApiJson(stdout);
  const records = res?.data?.items ?? res?.items ?? [];
  return { tableId: parsed.tableId, records };
}

export async function fetchSpreadsheetRowsViaLarkCli(parsed) {
  const metaRes = parseLarkApiJson(
    (await runLarkCli(['api', 'GET', `/open-apis/sheets/v3/spreadsheets/${parsed.spreadsheetToken}/sheets/query`, '--json'], 30000)).stdout,
  );
  const sheets = metaRes?.data?.sheets || [];
  const targetSheet = (parsed.sheetId ? sheets.find((s) => s.sheet_id === parsed.sheetId) : null) || sheets[0];
  if (!targetSheet) {
    throw new Error('未在飞书电子表格中找到工作表');
  }
  const valRes = parseLarkApiJson(
    (await runLarkCli(['api', 'GET', `/open-apis/sheets/v2/spreadsheets/${parsed.spreadsheetToken}/values/${targetSheet.sheet_id}`, '--json'], 30000)).stdout,
  );
  const values = valRes?.data?.valueRange?.values || [];
  const headers = values[0] || [];
  return {
    sheetTitle: targetSheet.title || targetSheet.sheet_id,
    headers,
    rows: values.slice(1),
  };
}

export async function downloadMediaViaLarkCli(fileToken) {
  const tmpFile = path.join(os.tmpdir(), `quiteer-feishu-${fileToken}-${Date.now()}.bin`);
  try {
    await runLarkCli(['api', 'GET', `/open-apis/drive/v1/medias/${fileToken}/download`, '-o', tmpFile], 60000);
    return fs.readFileSync(tmpFile);
  } finally {
    try {
      if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
    } catch {
      // ignore cleanup error
    }
  }
}

export async function updateBitableRecordViaLarkCli({ appToken, tableId, recordId, fields }) {
  const apiPath = `/open-apis/bitable/v1/apps/${appToken}/tables/${tableId}/records/${recordId}`;
  const { stdout } = await runLarkCli(['api', 'PUT', apiPath, '--data', JSON.stringify({ fields }), '--json'], 30000);
  const res = parseLarkApiJson(stdout);
  return res?.data?.record || {};
}

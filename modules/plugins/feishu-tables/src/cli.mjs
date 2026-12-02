#!/usr/bin/env node
import {
  clearSecrets,
  getTenantAccessToken,
  readSecrets,
  resolveAccessToken,
  runInteractiveOAuthLogin,
  SECRETS_PATH,
  writeSecrets,
} from './auth.mjs';
import {
  downloadFeishuMedia,
  fetchBitableRecords,
  fetchSpreadsheetRows,
  parseFeishuTableUrl,
  updateBitableRecord,
} from './feishu-client.mjs';
import {
  downloadMediaViaLarkCli,
  fetchBitableRecordsViaLarkCli,
  fetchSpreadsheetRowsViaLarkCli,
  getLarkCliStatus,
  isLarkCliAvailable,
  loginWithLarkCli,
  logoutLarkCli,
  updateBitableRecordViaLarkCli,
} from './lark-cli-adapter.mjs';
import { materializeTableArchive } from './materializer.mjs';

function parseArgs(argv) {
  const cmd = argv[0] || 'help';
  const opts = { cmd, mode: 'self-built', maxVersions: 5, project: process.cwd() };
  for (let i = 1; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--mode' && argv[i + 1]) opts.mode = argv[++i];
    else if (a === '--app-id' && argv[i + 1]) opts.appId = argv[++i];
    else if (a === '--app-secret' && argv[i + 1]) opts.appSecret = argv[++i];
    else if (a === '--url' && argv[i + 1]) opts.url = argv[++i];
    else if (a === '--project' && argv[i + 1]) opts.project = argv[++i];
    else if (a === '--task-id' && argv[i + 1]) opts.taskId = argv[++i];
    else if (a === '--title' && argv[i + 1]) opts.title = argv[++i];
    else if (a === '--release' && argv[i + 1]) opts.releaseVersion = argv[++i];
    else if (a === '--record-id' && argv[i + 1]) opts.recordId = argv[++i];
    else if (a === '--status' && argv[i + 1]) opts.status = argv[++i];
    else if (a === '--status-field' && argv[i + 1]) opts.statusField = argv[++i];
    else if (a === '--note' && argv[i + 1]) opts.note = argv[++i];
    else if (a === '--note-field' && argv[i + 1]) opts.noteField = argv[++i];
    else if (a === '--max-versions' && argv[i + 1]) opts.maxVersions = Number(argv[++i]) || 5;
  }
  return opts;
}

function flattenFieldValue(val, rowIndex, pendingAttachments) {
  if (val === null || val === undefined) return '';
  if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
    return String(val);
  }
  if (Array.isArray(val)) {
    const texts = [];
    for (const item of val) {
      if (item && typeof item === 'object' && item.file_token) {
        const name = item.name || `row-${rowIndex + 1}-${item.file_token.slice(0, 6)}.png`;
        pendingAttachments.push({ fileToken: item.file_token, filename: name, rowRef: rowIndex + 1 });
        texts.push(`[截图:${name}]`);
      } else if (item && typeof item === 'object' && item.text) {
        texts.push(item.text);
      } else if (item && typeof item === 'object' && item.name) {
        texts.push(item.name);
      } else {
        texts.push(String(item));
      }
    }
    return texts.join(', ');
  }
  if (typeof val === 'object' && val.text) return val.text;
  return JSON.stringify(val);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));

  if (opts.cmd === 'qr-login') {
    if (await isLarkCliAvailable()) {
      const res = await loginWithLarkCli();
      console.log(JSON.stringify(res));
      return;
    }
    const res = await runInteractiveOAuthLogin({
      appId: opts.appId,
      appSecret: opts.appSecret,
      openBrowser: true,
    });
    console.log(JSON.stringify(res));
    return;
  }

  if (opts.cmd === 'auth-status') {
    const larkStatus = await getLarkCliStatus();
    if (larkStatus?.loggedIn) {
      console.log(JSON.stringify(larkStatus));
      return;
    }
    const s = readSecrets();
    const oauthValid = Boolean(s.accessToken && (!s.expiresAt || Date.now() < Number(s.expiresAt) || s.refreshToken));
    const selfBuiltValid = Boolean(s.authMode === 'self-built' && s.appId && s.appSecret);
    const loggedIn = oauthValid || selfBuiltValid;
    console.log(
      JSON.stringify({
        loggedIn,
        authMode: loggedIn ? (selfBuiltValid ? 'self-built' : 'oauth-qr') : null,
        userName: loggedIn ? (selfBuiltValid ? '飞书自建应用' : s.userName || '飞书用户') : null,
        appId: s.appId || null,
        expiresAt: s.expiresAt || null,
      }),
    );
    return;
  }

  if (opts.cmd === 'logout') {
    await logoutLarkCli();
    clearSecrets();
    console.log(JSON.stringify({ loggedIn: false }));
    return;
  }

  if (opts.cmd === 'login') {
    const saved = readSecrets();
    const appId = opts.appId || saved.appId || process.env.QUITEER_FEISHU_APP_ID || '';
    const appSecret = opts.appSecret || saved.appSecret || process.env.QUITEER_FEISHU_APP_SECRET || '';
    if (!appId || !appSecret) {
      console.error('请填写飞书应用的 App ID 与 App Secret');
      process.exit(1);
    }
    if (opts.mode === 'oauth') {
      const res = await runInteractiveOAuthLogin({ appId, appSecret, openBrowser: true });
      console.log(JSON.stringify({ ...res, authMode: 'oauth-qr' }));
    } else {
      const nextSecrets = { authMode: 'self-built', appId, appSecret, savedAt: new Date().toISOString() };
      await getTenantAccessToken(nextSecrets, SECRETS_PATH);
      console.log(JSON.stringify({ loggedIn: true, authMode: 'self-built', userName: '飞书自建应用', appId }));
    }
    return;
  }

  if (opts.cmd === 'pull') {
    if (!opts.url) {
      console.error('用法: quiteer-feishu-tables pull --url <飞书表格链接> --project <项目目录> [--task-id FEISHU-TABLE]');
      process.exit(1);
    }

    const larkStatus = await getLarkCliStatus();
    const useLarkCli = Boolean(larkStatus?.loggedIn);
    const token = useLarkCli ? null : await resolveAccessToken();
    const parsed = parseFeishuTableUrl(opts.url);
    const rows = [];
    const pendingAttachments = [];

    if (parsed.kind === 'bitable') {
      const { tableId, records } = useLarkCli
        ? await fetchBitableRecordsViaLarkCli(parsed)
        : await fetchBitableRecords(token, parsed);
      records.forEach((rec, idx) => {
        const flat = rec.record_id ? { record_id: rec.record_id } : {};
        for (const [k, v] of Object.entries(rec.fields || {})) {
          flat[k] = flattenFieldValue(v, idx, pendingAttachments);
        }
        rows.push(flat);
      });
      opts.taskId = opts.taskId || `FEISHU-${tableId.slice(0, 8)}`;
    } else {
      const { sheetTitle, headers, rows: rawRows } = useLarkCli
        ? await fetchSpreadsheetRowsViaLarkCli(parsed)
        : await fetchSpreadsheetRows(token, parsed);
      for (const r of rawRows) {
        const obj = {};
        headers.forEach((h, idx) => {
          if (h) obj[String(h)] = r[idx] ?? '';
        });
        rows.push(obj);
      }
      opts.title = opts.title || sheetTitle;
      opts.taskId = opts.taskId || `SHEET-${parsed.spreadsheetToken.slice(0, 8)}`;
    }

    const attachments = [];
    for (const att of pendingAttachments) {
      try {
        const buffer = useLarkCli
          ? await downloadMediaViaLarkCli(att.fileToken)
          : await downloadFeishuMedia(token, att.fileToken);
        attachments.push({ filename: att.filename, rowRef: att.rowRef, buffer });
      } catch (err) {
        console.warn(`跳过下载失败附件 ${att.filename}: ${err.message}`);
      }
    }

    const res = materializeTableArchive({
      projectRoot: opts.project,
      taskId: opts.taskId,
      title: opts.title || opts.taskId,
      releaseVersion: opts.releaseVersion || 'unassigned',
      sourceUrl: opts.url,
      rows,
      attachments,
      maxVersions: opts.maxVersions,
    });

    console.log(
      `OK: 已汇总 ${rows.length} 条记录与 ${res.assetCount} 张去重截图 -> ${res.taskId} [迭代 ${res.releaseVersion} · 拉取 r${res.pullRev}] (保留 ${res.retainedVersions} 次拉取)`,
    );
    return;
  }

  if (opts.cmd === 'report-back') {
    if (!opts.url || !opts.recordId || (!opts.status && !opts.note)) {
      console.error(
        '用法: quiteer-feishu-tables report-back --url <飞书多维表格URL> --record-id <rec_xxx> --status <状态> [--note <备注>] [--status-field 状态] [--note-field 备注]',
      );
      process.exit(1);
    }
    const larkStatus = await getLarkCliStatus();
    const useLarkCli = Boolean(larkStatus?.loggedIn);
    const token = useLarkCli ? null : await resolveAccessToken();
    const parsed = parseFeishuTableUrl(opts.url);
    if (parsed.kind !== 'bitable') {
      throw new Error('目前回填状态仅支持飞书多维表格（/base/ URL）');
    }
    const fields = {};
    if (opts.status) fields[opts.statusField || '状态'] = opts.status;
    if (opts.note) fields[opts.noteField || '备注'] = opts.note;
    if (useLarkCli) {
      await updateBitableRecordViaLarkCli({
        appToken: parsed.appToken,
        tableId: parsed.tableId,
        recordId: opts.recordId,
        fields,
      });
    } else {
      await updateBitableRecord(token, {
        appToken: parsed.appToken,
        tableId: parsed.tableId,
        recordId: opts.recordId,
        fields,
      });
    }
    console.log(`OK: 已回填 ${opts.recordId} (${Object.entries(fields).map(([k, v]) => `${k}=${v}`).join(', ')})`);
    return;
  }

  console.log(`quiteer-plugin-feishu-tables (Quiteer Loom 独立外部插件)
用法:
  login  --app-id <ID> --app-secret <SECRET> [--mode self-built|oauth]   保存凭据（默认自建应用）
  pull        --url <飞书表格URL> --project <项目目录> [--release v2.4.0] [--task-id <ID>]       拉取表格、下载截图并版本化归档
  report-back --url <飞书多维表格URL> --record-id <rec_xxx> --status <状态> [--note <备注>]      回填飞书多维表格状态与备注`);
}

main().catch((err) => {
  console.error(`[feishu-tables] ${err.message}`);
  process.exit(1);
});

/**
 * 飞书表格 URL 解析与数据/附件拉取客户端（兼容多维表格 Bitable 与普通电子表格 Sheets）
 */

export function parseFeishuTableUrl(rawUrl) {
  const url = new URL(rawUrl);
  const pathname = url.pathname;

  // 多维表格：https://xxx.feishu.cn/base/<app_token>?table=<table_id>&view=<view_id>
  const baseMatch = pathname.match(/\/base\/([A-Za-z0-9_-]+)/);
  if (baseMatch) {
    return {
      kind: 'bitable',
      appToken: baseMatch[1],
      tableId: url.searchParams.get('table') || undefined,
      viewId: url.searchParams.get('view') || undefined,
    };
  }

  // 普通电子表格：https://xxx.feishu.cn/sheets/<spreadsheet_token>?sheet=<sheet_id>
  const sheetMatch = pathname.match(/\/sheets\/([A-Za-z0-9_-]+)/);
  if (sheetMatch) {
    return {
      kind: 'sheets',
      spreadsheetToken: sheetMatch[1],
      sheetId: url.searchParams.get('sheet') || undefined,
    };
  }

  throw new Error(`无法识别的飞书表格链接（仅支持 /base/ 多维表格或 /sheets/ 电子表格）: ${rawUrl}`);
}

export async function fetchBitableRecords(accessToken, { appToken, tableId, viewId }) {
  let resolvedTableId = tableId;
  if (!resolvedTableId) {
    const tResp = await fetch(
      `https://open.feishu.cn/open-apis/bitable/v1/apps/${appToken}/tables`,
      { headers: { Authorization: `Bearer ${accessToken}` } },
    );
    const tJson = await tResp.json();
    resolvedTableId = tJson.data?.items?.[0]?.table_id;
    if (!resolvedTableId) {
      throw new Error(`未找到多维表格内的数据表: ${tJson.msg || tResp.status}`);
    }
  }

  const records = [];
  let pageToken = '';
  do {
    const params = new URLSearchParams({ page_size: '100' });
    if (viewId) params.set('view_id', viewId);
    if (pageToken) params.set('page_token', pageToken);

    const resp = await fetch(
      `https://open.feishu.cn/open-apis/bitable/v1/apps/${appToken}/tables/${resolvedTableId}/records?${params}`,
      { headers: { Authorization: `Bearer ${accessToken}` } },
    );
    const json = await resp.json();
    if (json.code !== 0) {
      throw new Error(`拉取多维表格记录失败: ${json.msg || resp.status}`);
    }
    records.push(...(json.data?.items || []));
    pageToken = json.data?.has_more ? json.data.page_token : '';
  } while (pageToken);

  return { tableId: resolvedTableId, records };
}

export async function fetchSpreadsheetRows(accessToken, { spreadsheetToken, sheetId }) {
  const metaResp = await fetch(
    `https://open.feishu.cn/open-apis/sheets/v3/spreadsheets/${spreadsheetToken}/sheets/query`,
    { headers: { Authorization: `Bearer ${accessToken}` } },
  );
  const metaJson = await metaResp.json();
  const sheets = metaJson.data?.sheets || [];
  const targetSheet = sheetId
    ? sheets.find((s) => s.sheet_id === sheetId) || sheets[0]
    : sheets[0];
  if (!targetSheet) {
    throw new Error(`未找到飞书电子表格工作表: ${metaJson.msg || metaResp.status}`);
  }

  const valResp = await fetch(
    `https://open.feishu.cn/open-apis/sheets/v2/spreadsheets/${spreadsheetToken}/values/${encodeURIComponent(targetSheet.sheet_id)}`,
    { headers: { Authorization: `Bearer ${accessToken}` } },
  );
  const valJson = await valResp.json();
  if (valJson.code !== 0) {
    throw new Error(`读取飞书电子表格内容失败: ${valJson.msg || valResp.status}`);
  }

  const values = valJson.data?.valueRange?.values || [];
  const [headers = [], ...rows] = values;
  return { sheetTitle: targetSheet.title, headers, rows };
}

export async function downloadFeishuMedia(accessToken, fileToken) {
  const resp = await fetch(
    `https://open.feishu.cn/open-apis/drive/v1/medias/${encodeURIComponent(fileToken)}/download`,
    { headers: { Authorization: `Bearer ${accessToken}` } },
  );
  if (!resp.ok) {
    throw new Error(`下载飞书附件 ${fileToken} 失败: HTTP ${resp.status}`);
  }
  return Buffer.from(await resp.arrayBuffer());
}


export async function updateBitableRecord(accessToken, { appToken, tableId, recordId, fields }) {
  if (!tableId) {
    throw new Error('回填多维表格状态需要链接中包含 ?table=<table_id>');
  }
  const resp = await fetch(
    `https://open.feishu.cn/open-apis/bitable/v1/apps/${appToken}/tables/${tableId}/records/${encodeURIComponent(recordId)}`,
    {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({ fields }),
    },
  );
  const json = await resp.json();
  if (json.code !== 0) {
    throw new Error(`回填飞书多维表格失败: ${json.msg || resp.status}`);
  }
  return json.data?.record;
}

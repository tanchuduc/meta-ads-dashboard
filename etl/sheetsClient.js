/**
 * etl/sheetsClient.js — Google Sheets API v4 Client (Zero-dependency Service Account JWT + Smart Upsert)
 */

const crypto = require('crypto');

function base64Url(input) {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

async function getAccessToken(creds) {
  const now = Math.floor(Date.now() / 1000);
  const header = base64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = base64Url(JSON.stringify({
    iss: creds.client_email,
    scope: 'https://www.googleapis.com/auth/spreadsheets',
    aud: creds.token_uri || 'https://oauth2.googleapis.com/token',
    exp: now + 3600,
    iat: now
  }));
  const signingInput = `${header}.${claim}`;
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(signingInput);
  const signature = signer.sign(creds.private_key)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');

  const jwt = `${signingInput}.${signature}`;
  const resp = await fetch(creds.token_uri || 'https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: jwt
    })
  });
  const data = await resp.json();
  if (!data.access_token) {
    throw new Error(`Không lấy được Google OAuth token: ${JSON.stringify(data)}`);
  }
  return data.access_token;
}

function parseSheetDate(v) {
  if (v === '' || v == null) return '';
  if (typeof v === 'number' && v > 30000 && v < 60000) {
    return new Date(Date.UTC(1899, 11, 30) + Math.round(v) * 86400000).toISOString().slice(0, 10);
  }
  const s = String(v).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (m) {
    const p1 = parseInt(m[1], 10);
    const p2 = parseInt(m[2], 10);
    if (p1 > 12) return `${m[3]}-${String(p2).padStart(2, '0')}-${String(p1).padStart(2, '0')}`;
    return `${m[3]}-${String(p1).padStart(2, '0')}-${String(p2).padStart(2, '0')}`;
  }
  return s;
}

async function sheetsRequest(url, token, opts = {}) {
  const resp = await fetch(url, {
    ...opts,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...(opts.headers || {})
    }
  });
  const data = await resp.json();
  if (!resp.ok || data.error) {
    throw new Error(`Google Sheets API error (${resp.status}): ${JSON.stringify(data.error || data)}`);
  }
  return data;
}

async function readSheetValues(spreadsheetId, range, token) {
  const url = `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values/${encodeURIComponent(range)}?valueRenderOption=UNFORMATTED_VALUE`;
  const data = await sheetsRequest(url, token);
  return data.values || [];
}

async function writeSheetValuesChunked(spreadsheetId, sheetName, startRow, rows, token) {
  const CHUNK_SIZE = 2000;
  for (let i = 0; i < rows.length; i += CHUNK_SIZE) {
    const chunk = rows.slice(i, i + CHUNK_SIZE);
    const rStart = startRow + i;
    const range = `${sheetName}!A${rStart}`;
    const url = `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values/${encodeURIComponent(range)}?valueInputOption=USER_ENTERED`;
    await sheetsRequest(url, token, {
      method: 'PUT',
      body: JSON.stringify({ values: chunk })
    });
  }
}

async function clearSheetRange(spreadsheetId, range, token) {
  const url = `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values/${encodeURIComponent(range)}:clear`;
  await sheetsRequest(url, token, { method: 'POST', body: '{}' });
}

/**
 * Upsert thông minh theo [since..until] & danh sách accountIds đã kéo thành công.
 * - Chỉ ghi lại khi có thay đổi thực sự; tránh clear/rewrite vô ích.
 * - Tự động chuẩn hóa ngày & ghi số dạng float chuẩn (không bị lỗi dấu phẩy/chấm locale).
 */
async function upsertSheetRange(spreadsheetId, sheetName, dateColIdx, sinceStr, untilStr, succeededAccIds, newRows, token) {
  const all = await readSheetValues(spreadsheetId, `${sheetName}!A:AN`, token);
  const existingData = all.length > 1 ? all.slice(1) : [];

  const kept = [];
  let removed = 0;
  for (const row of existingData) {
    const accId = String(row[0] || '').trim();
    const d = parseSheetDate(row[dateColIdx]);
    if (succeededAccIds.has(accId) && d >= sinceStr && d <= untilStr) {
      removed++;
      continue;
    }
    // Chuẩn hóa lại ô ngày nếu đang là serial number để giữ đồng nhất khi ghi lại
    if (typeof row[dateColIdx] === 'number' && d) {
      row[dateColIdx] = d;
    }
    kept.push(row);
  }

  if (removed === 0 && newRows.length === 0) {
    return { existing: existingData.length, removed: 0, added: 0, finalCount: existingData.length };
  }

  if (removed === 0 && newRows.length > 0) {
    // Chỉ append phần mới từ dòng cuối cùng -> siêu nhanh, không đụng tới dữ liệu cũ
    await writeSheetValuesChunked(spreadsheetId, sheetName, existingData.length + 2, newRows, token);
    return { existing: existingData.length, removed: 0, added: newRows.length, finalCount: existingData.length + newRows.length };
  }

  // Khi có dòng bị xóa trong cửa sổ cập nhật: ghi đè sạch phần kept + newRows rồi xóa phần dư
  const combined = kept.concat(newRows);
  if (combined.length > 0) {
    await writeSheetValuesChunked(spreadsheetId, sheetName, 2, combined, token);
  }
  const oldTotalRow = existingData.length + 1;
  const newTotalRow = combined.length + 1;
  if (oldTotalRow > newTotalRow) {
    await clearSheetRange(spreadsheetId, `${sheetName}!A${newTotalRow + 1}:AN${oldTotalRow}`, token);
  }
  return { existing: existingData.length, removed, added: newRows.length, finalCount: combined.length };
}

module.exports = {
  getAccessToken,
  upsertSheetRange
};

/**
 * etl/metaClient.js — Meta Marketing API Client (Sync + Async + Auto-Split + Retry)
 */

const { META_API_VERSION, INSIGHT_FIELDS, diffDaysInclusive } = require('./config');

const sleep = ms => new Promise(r => setTimeout(r, ms));

function isRateLimited(err) {
  return !!err && (err.code === 80004 || err.code === 613);
}

function isOverload(err) {
  if (!err) return false;
  if (err.code === 1 && err.error_subcode === 99) return true;
  if (err.code === 2) return true;
  const msg = String(err.message || '').toLowerCase();
  return msg.includes('reduce the amount of data') ||
    msg.includes('too much data') ||
    msg.includes('timeout') ||
    msg.includes('timed out') ||
    (err.code === 1 && msg.includes('unknown error'));
}

function isTransient(err) {
  return !!err && [1, 2, 4, 17].includes(err.code);
}

async function fetchJsonWithRetry(url, token, opts = {}, maxRetries = 4) {
  let wait = 2000;
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      const resp = await fetch(url, {
        ...opts,
        headers: {
          Authorization: `Bearer ${token}`,
          ...(opts.headers || {})
        }
      });
      const data = await resp.json();
      if (!data.error) return data;
      if (isRateLimited(data.error)) {
        if (attempt === maxRetries) return data;
        console.warn(`  [Meta] Rate limit (${data.error.code}), chờ 30s rồi thử lại...`);
        await sleep(30000);
        continue;
      }
      if (isOverload(data.error) && opts.failFastOnOverload) {
        return data;
      }
      if ((isTransient(data.error) || isOverload(data.error)) && attempt < maxRetries) {
        await sleep(wait);
        wait *= 2;
        continue;
      }
      return data;
    } catch (err) {
      if (attempt === maxRetries) return { error: { message: err.message } };
      await sleep(wait);
      wait *= 2;
    }
  }
  return { error: { message: 'Max retries reached' } };
}

async function fetchPaginatedSettings(actId, edge, fields, token) {
  const map = {};
  let url = `https://graph.facebook.com/${META_API_VERSION}/${actId}/${edge}?fields=${encodeURIComponent(fields)}&limit=250`;
  let guard = 0;
  while (url && guard < 40) {
    const data = await fetchJsonWithRetry(url, token);
    if (!data || data.error) {
      if (data && data.error) {
        console.warn(`  [Meta] Lỗi lấy ${edge} cho ${actId}: ${data.error.message}`);
      }
      break;
    }
    for (const item of (data.data || [])) {
      map[item.name] = {
        id: item.id,
        bid_strategy: item.bid_strategy || '',
        daily_budget: item.daily_budget ? (parseFloat(item.daily_budget) || 0) : 0
      };
    }
    url = (data.paging && data.paging.next) ? data.paging.next : null;
    guard++;
  }
  return map;
}

async function fetchCampaignSettings(actId, token) {
  return fetchPaginatedSettings(actId, 'campaigns', 'id,name,objective,bid_strategy,daily_budget', token);
}

async function fetchAdSetSettings(actId, token) {
  return fetchPaginatedSettings(actId, 'adsets', 'name,bid_strategy,daily_budget', token);
}

function buildInsightsParams(tier, sinceStr, untilStr) {
  const base = {
    time_increment: '1',
    include_archived: 'true',
    filtering: JSON.stringify([{ field: 'impressions', operator: 'GREATER_THAN', value: '0' }]),
    time_range: JSON.stringify({ since: sinceStr, until: untilStr })
  };
  if (tier === 'campaign') {
    return { ...base, level: 'campaign', fields: INSIGHT_FIELDS };
  }
  if (tier === 'adset') {
    return { ...base, level: 'adset', fields: `adset_name,${INSIGHT_FIELDS}` };
  }
  if (tier === 'ad') {
    return { ...base, level: 'ad', fields: `ad_id,ad_name,adset_name,${INSIGHT_FIELDS}` };
  }
  throw new Error(`Unsupported tier: ${tier}`);
}

async function fetchInsightsSync(actId, params, token) {
  const qs = new URLSearchParams({ ...params, limit: '500' }).toString();
  let url = `https://graph.facebook.com/${META_API_VERSION}/${actId}/insights?${qs}`;
  const items = [];
  while (url) {
    const data = await fetchJsonWithRetry(url, token, { failFastOnOverload: true }, 3);
    if (!data || data.error) {
      return { ok: false, overload: isOverload(data && data.error), error: data && data.error };
    }
    for (const row of (data.data || [])) items.push(row);
    url = (data.paging && data.paging.next) ? data.paging.next : null;
  }
  return { ok: true, items };
}

async function fetchInsightsAsync(actId, params, token) {
  const createUrl = `https://graph.facebook.com/${META_API_VERSION}/${actId}/insights`;
  const body = new URLSearchParams(params);
  const created = await fetchJsonWithRetry(createUrl, token, { method: 'POST', body, failFastOnOverload: true }, 3);
  if (!created || !created.report_run_id) {
    return { ok: false, overload: isOverload(created && created.error), error: created && created.error };
  }

  const runId = created.report_run_id;
  const pollUrl = `https://graph.facebook.com/${META_API_VERSION}/${runId}?fields=id,async_status,async_percent_completion`;
  const start = Date.now();
  while (Date.now() - start < 10 * 60 * 1000) {
    await sleep(2500);
    const st = await fetchJsonWithRetry(pollUrl, token, {}, 3);
    if (st && st.async_status === 'Job Completed') {
      break;
    }
    if (st && (st.async_status === 'Job Failed' || st.async_status === 'Job Skipped')) {
      return { ok: false, overload: true, error: { message: `Meta async status: ${st.async_status}` } };
    }
    if (st && st.error && !isTransient(st.error)) {
      return { ok: false, overload: isOverload(st.error), error: st.error };
    }
  }

  let nextUrl = `https://graph.facebook.com/${META_API_VERSION}/${runId}/insights?limit=500`;
  const items = [];
  while (nextUrl) {
    const page = await fetchJsonWithRetry(nextUrl, token, { failFastOnOverload: true }, 3);
    if (!page || page.error) {
      return { ok: false, overload: isOverload(page && page.error), error: page && page.error };
    }
    for (const row of (page.data || [])) items.push(row);
    nextUrl = (page.paging && page.paging.next) ? page.paging.next : null;
  }
  return { ok: true, items };
}

/**
 * Kéo Insights cho 1 tài khoản trong khoảng ngày [sinceStr..untilStr], tự động chia đôi nếu quá tải.
 */
async function fetchInsightsRange(actId, tier, sinceStr, untilStr, token) {
  const span = diffDaysInclusive(sinceStr, untilStr);
  const params = buildInsightsParams(tier, sinceStr, untilStr);

  // Khoảng ngắn (<= 7 ngày cho campaign/adset, <= 3 ngày cho ad) thử Sync trước cho nhanh
  const preferSync = (tier === 'ad' && span <= 3) || (tier !== 'ad' && span <= 7);
  if (preferSync) {
    const syncRes = await fetchInsightsSync(actId, params, token);
    if (syncRes.ok) return syncRes.items;
  }

  const asyncRes = await fetchInsightsAsync(actId, params, token);
  if (asyncRes.ok) return asyncRes.items;

  if (span > 1) {
    const sMs = Date.parse(sinceStr + 'T00:00:00Z');
    const midOffset = Math.floor((span - 1) / 2);
    const midEnd = new Date(sMs + midOffset * 86400000).toISOString().slice(0, 10);
    const midNext = new Date(sMs + (midOffset + 1) * 86400000).toISOString().slice(0, 10);
    console.warn(`  [Meta] Chia đôi ${actId} (${tier}: ${sinceStr}..${untilStr}) -> ${sinceStr}..${midEnd} & ${midNext}..${untilStr}`);
    const left = await fetchInsightsRange(actId, tier, sinceStr, midEnd, token);
    const right = await fetchInsightsRange(actId, tier, midNext, untilStr, token);
    return left.concat(right);
  }

  throw new Error(`Meta API error (${actId}, ${tier}, ${sinceStr}..${untilStr}): ${JSON.stringify(asyncRes.error)}`);
}

module.exports = {
  fetchCampaignSettings,
  fetchAdSetSettings,
  fetchInsightsRange
};

/**
 * etl/config.js — Cấu hình tập trung cho Node.js Meta Ads ETL
 *
 * Biến môi trường bắt buộc (khi chạy GitHub Actions hoặc local):
 *   - META_ACCESS_TOKEN         : System User Access Token của Meta Marketing API
 *   - GOOGLE_SERVICE_ACCOUNT_JSON: Nội dung JSON (hoặc đường dẫn file) của Google Service Account
 *
 * Biến môi trường tùy chọn:
 *   - CAMPAIGN_SHEET_ID, ADSET_SHEET_ID, AD_SHEET_ID
 *   - META_API_VERSION (mặc định: v18.0)
 *   - LOOKBACK_DAYS    (mặc định: 7)
 *   - CONCURRENCY      (mặc định: 3 tài khoản chạy song song)
 */

const fs = require('fs');

const META_API_VERSION = process.env.META_API_VERSION || 'v18.0';
const LOOKBACK_DAYS = parseInt(process.env.LOOKBACK_DAYS || '7', 10);
const CONCURRENCY = Math.max(1, parseInt(process.env.CONCURRENCY || '3', 10));

const SHEET_IDS = {
  campaign: process.env.CAMPAIGN_SHEET_ID || '1O2bSAwsBo9dN7VcP0hSz12TVALYwMFY3H0B3clUVhKA',
  adset: process.env.ADSET_SHEET_ID || '1ssHWCykly0n1bSCuRKKcym5H0BXBMo4I1zScZ0hyUYk',
  ad: process.env.AD_SHEET_ID || '1XqpjXOoouJbuSJ1ghAVrX6HeK4sMraOYsloF6EMXWWE'
};

const SHEET_TABS = {
  campaign: 'data - by day',
  adset: 'data - adset - by day',
  ad: 'data - ad - by day'
};

// Danh sách 7 tài khoản quảng cáo đang hoạt động
const AD_ACCOUNTS = [
  { id: 'act_988452388193871',  name: 'Alpha 1 GMT +7 20tr - Hoa',        shortName: 'Alpha 1 (Hoa)' },
  { id: 'act_3863604326993604', name: 'TKQC Alpha 2 GMT-7- Hoa',          shortName: 'Alpha 2 (Hoa)' },
  { id: 'act_140020454941995',  name: 'Alpha 5 GMT -7 - Tấn',             shortName: 'Alpha 5 (Tấn)' },
  { id: 'act_856434001679007',  name: 'Alpha 3 GMT-3 MKT AB - Thảo',      shortName: 'Alpha 3 (Thảo)' },
  { id: 'act_1855997818105694', name: 'Alpha 6 - GMT -3 - Tấn',           shortName: 'Alpha 6 (Tấn)' },
  { id: 'act_542081774682636',  name: 'Alpha 7 - GMT-3 - HTXB - Phương',  shortName: 'Alpha 7 (Phương)' },
  { id: 'act_1845118092714419', name: 'TK 1 - MKT Alpha - Thảo',          shortName: 'TK 1 (Thảo)' }
];

const INSIGHT_FIELDS = [
  'campaign_name', 'objective', 'attribution_setting', 'date_stop',
  'quality_ranking', 'engagement_rate_ranking', 'conversion_rate_ranking',
  'optimization_goal',
  'frequency', 'cpm', 'reach', 'impressions',
  'actions', 'action_values', 'cost_per_action_type',
  'spend', 'ctr', 'clicks', 'purchase_roas', 'inline_link_clicks',
  'video_p25_watched_actions', 'video_p50_watched_actions', 'video_p75_watched_actions',
  'video_p95_watched_actions', 'video_p100_watched_actions', 'video_thruplay_watched_actions'
].join(',');

function getMetaToken() {
  const token = String(process.env.META_ACCESS_TOKEN || '').trim();
  if (!token) {
    throw new Error('Thiếu biến môi trường META_ACCESS_TOKEN.');
  }
  return token;
}

function getServiceAccountCreds() {
  const raw = String(process.env.GOOGLE_SERVICE_ACCOUNT_JSON || '').trim();
  if (!raw) {
    throw new Error('Thiếu biến môi trường GOOGLE_SERVICE_ACCOUNT_JSON.');
  }
  if (raw.startsWith('{')) {
    return JSON.parse(raw);
  }
  return JSON.parse(fs.readFileSync(raw, 'utf8'));
}

/**
 * Trả về ngày hiện tại theo múi giờ Việt Nam (Asia/Ho_Chi_Minh, GMT+7) dạng YYYY-MM-DD.
 */
function getTodayVn() {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Ho_Chi_Minh',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  });
  return fmt.format(new Date());
}

function shiftIsoDate(isoDate, deltaDays) {
  const ms = Date.parse(isoDate + 'T00:00:00Z') + deltaDays * 86400000;
  return new Date(ms).toISOString().slice(0, 10);
}

function getYesterdayVn() {
  return shiftIsoDate(getTodayVn(), -1);
}

function getDateNDaysAgoVn(n) {
  return shiftIsoDate(getTodayVn(), -Math.abs(n));
}

function diffDaysInclusive(sinceStr, untilStr) {
  const s = Date.parse(sinceStr + 'T00:00:00Z');
  const u = Date.parse(untilStr + 'T00:00:00Z');
  if (isNaN(s) || isNaN(u) || u < s) return 0;
  return Math.round((u - s) / 86400000) + 1;
}

function chunkDateRange(sinceStr, untilStr, chunkDays) {
  const chunks = [];
  let cur = sinceStr;
  while (cur <= untilStr) {
    const endCandidate = shiftIsoDate(cur, chunkDays - 1);
    const end = endCandidate < untilStr ? endCandidate : untilStr;
    chunks.push({ since: cur, until: end });
    cur = shiftIsoDate(end, 1);
  }
  return chunks;
}

module.exports = {
  META_API_VERSION,
  LOOKBACK_DAYS,
  CONCURRENCY,
  SHEET_IDS,
  SHEET_TABS,
  AD_ACCOUNTS,
  INSIGHT_FIELDS,
  getMetaToken,
  getServiceAccountCreds,
  getTodayVn,
  getYesterdayVn,
  getDateNDaysAgoVn,
  shiftIsoDate,
  diffDaysInclusive,
  chunkDateRange
};

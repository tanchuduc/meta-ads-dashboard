/**
 * etl/sync.js — CLI Orchestrator cho Meta Ads ETL (Node.js + GitHub Actions)
 *
 * Cách dùng:
 *   node etl/sync.js --mode daily --tiers campaign,adset,ad
 *   node etl/sync.js --mode backfill --days 90 --tiers campaign,adset,ad
 *   node etl/sync.js --mode backfill --since 2026-01-01 --until 2026-12-07 --tiers campaign,adset,ad
 */

const {
  LOOKBACK_DAYS,
  CONCURRENCY,
  SHEET_IDS,
  SHEET_TABS,
  AD_ACCOUNTS,
  getMetaToken,
  getServiceAccountCreds,
  getYesterdayVn,
  getDateNDaysAgoVn,
  chunkDateRange
} = require('./config');
const {
  fetchCampaignSettings,
  fetchAdSetSettings,
  fetchInsightsRange
} = require('./metaClient');
const {
  buildCampaignRow,
  buildAdSetRow,
  buildAdRow,
  isNonZeroInsight
} = require('./rowBuilders');
const { getAccessToken, upsertSheetRange } = require('./sheetsClient');

const TIER_CONFIG = {
  campaign: {
    sheetId: SHEET_IDS.campaign,
    tabName: SHEET_TABS.campaign,
    dateColIdx: 6,
    chunkDays: 30,
    fetchSettings: fetchCampaignSettings,
    buildRow: buildCampaignRow
  },
  adset: {
    sheetId: SHEET_IDS.adset,
    tabName: SHEET_TABS.adset,
    dateColIdx: 7,
    chunkDays: 14,
    fetchSettings: fetchAdSetSettings,
    buildRow: buildAdSetRow
  },
  ad: {
    sheetId: SHEET_IDS.ad,
    tabName: SHEET_TABS.ad,
    dateColIdx: 9,
    chunkDays: 7,
    fetchSettings: fetchCampaignSettings,
    buildRow: buildAdRow
  }
};

function parseArgs(argv) {
  const args = {
    mode: 'daily',
    days: null,
    since: null,
    until: null,
    tiers: ['campaign', 'adset', 'ad']
  };
  for (let i = 2; i < argv.length; i++) {
    const k = argv[i];
    const v = argv[i + 1];
    if (k === '--mode' && v) { args.mode = v; i++; }
    else if (k === '--days' && v) { args.days = parseInt(v, 10); i++; }
    else if (k === '--since' && v) { args.since = v; i++; }
    else if (k === '--until' && v) { args.until = v; i++; }
    else if (k === '--tiers' && v) {
      args.tiers = v.split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
      i++;
    }
  }
  return args;
}

async function runPool(items, concurrency, fn) {
  const results = new Array(items.length);
  let nextIdx = 0;
  async function worker() {
    while (nextIdx < items.length) {
      const idx = nextIdx++;
      results[idx] = await fn(items[idx], idx);
    }
  }
  const workers = [];
  for (let i = 0; i < Math.min(concurrency, items.length); i++) {
    workers.push(worker());
  }
  await Promise.all(workers);
  return results;
}

async function syncTier(tier, sinceStr, untilStr, metaToken, sheetsToken) {
  const cfg = TIER_CONFIG[tier];
  if (!cfg) throw new Error(`Tier không hợp lệ: ${tier}`);

  const chunks = chunkDateRange(sinceStr, untilStr, cfg.chunkDays);
  console.log(`\n▶ [${tier.toUpperCase()}] Bắt đầu đồng bộ ${sinceStr} → ${untilStr} (${chunks.length} chunk, ${AD_ACCOUNTS.length} TKQC, concurrency=${CONCURRENCY})`);

  const settingsCache = {};
  const allRows = [];
  const succeededAccIds = new Set();
  const failedAccounts = [];

  await runPool(AD_ACCOUNTS, CONCURRENCY, async acc => {
    try {
      const accItems = [];
      for (const ch of chunks) {
        const items = await fetchInsightsRange(acc.id, tier, ch.since, ch.until, metaToken);
        for (const it of items) {
          if (isNonZeroInsight(it)) accItems.push(it);
        }
      }
      if (accItems.length > 0 && !settingsCache[acc.id]) {
        settingsCache[acc.id] = await cfg.fetchSettings(acc.id, metaToken);
      }
      const settings = settingsCache[acc.id] || {};
      for (const it of accItems) {
        allRows.push(cfg.buildRow(it, settings, acc));
      }
      succeededAccIds.add(acc.id);
      console.log(`  ✓ ${acc.shortName.padEnd(18)}: ${accItems.length} dòng`);
    } catch (err) {
      failedAccounts.push({ id: acc.id, name: acc.shortName, error: err.message });
      console.error(`  ✗ ${acc.shortName.padEnd(18)}: LỖI — ${err.message}`);
    }
  });

  if (succeededAccIds.size === 0) {
    throw new Error(`[${tier}] Toàn bộ tài khoản đều lỗi, hủy ghi sheet để bảo vệ dữ liệu cũ.`);
  }

  const upsertRes = await upsertSheetRange(
    cfg.sheetId,
    cfg.tabName,
    cfg.dateColIdx,
    sinceStr,
    untilStr,
    succeededAccIds,
    allRows,
    sheetsToken
  );

  console.log(
    `✔ [${tier.toUpperCase()}] Đã cập nhật "${cfg.tabName}": xóa ${upsertRes.removed} dòng cũ, ghi ${upsertRes.added} dòng mới (tổng hiện tại: ${upsertRes.finalCount} dòng).`
  );
  if (failedAccounts.length > 0) {
    console.warn(`  ⚠ Có ${failedAccounts.length} TKQC lỗi (dữ liệu cũ của các TK này được giữ nguyên):`, failedAccounts);
  }
  return { tier, ...upsertRes, failedAccounts };
}

async function main() {
  const t0 = Date.now();
  const args = parseArgs(process.argv);

  const untilStr = args.until || getYesterdayVn();
  let sinceStr = args.since;
  if (!sinceStr) {
    const days = args.days || (args.mode === 'backfill' ? 90 : LOOKBACK_DAYS);
    sinceStr = getDateNDaysAgoVn(days);
  }

  console.log(`=== Meta Ads Node.js ETL | Mode: ${args.mode} | Range: ${sinceStr} .. ${untilStr} | Tiers: ${args.tiers.join(', ')} ===`);

  const metaToken = getMetaToken();
  const saCreds = getServiceAccountCreds();
  const sheetsToken = await getAccessToken(saCreds);

  const summary = [];
  for (const tier of args.tiers) {
    const res = await syncTier(tier, sinceStr, untilStr, metaToken, sheetsToken);
    summary.push(res);
  }

  const elapsedSec = ((Date.now() - t0) / 1000).toFixed(1);
  console.log(`\n🎉 HOÀN TẤT ETL trong ${elapsedSec}s!`, JSON.stringify(summary));
}

main().catch(err => {
  console.error('❌ ETL thất bại:', err);
  process.exit(1);
});

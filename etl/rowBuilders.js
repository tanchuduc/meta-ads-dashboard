/**
 * etl/rowBuilders.js — Chuẩn hóa mapping 1:1 với DataPipeline.gs, AdSetPipeline.gs, AdPipeline.gs
 */

const OPTIMIZATION_GOAL_ACTION_MAP = {
  'OFFSITE_CONVERSIONS': ['omni_purchase', 'purchase'],
  'ONSITE_CONVERSIONS':  ['omni_purchase', 'purchase'],
  'VALUE':               ['omni_purchase', 'purchase'],
  'LANDING_PAGE_VIEWS':  ['landing_page_view'],
  'LINK_CLICKS':         ['link_click'],
  'LEAD_GENERATION':     ['lead', 'onsite_conversion.lead_grouped', 'offsite_conversion.fb_pixel_lead'],
  'QUALITY_LEAD':        ['lead', 'onsite_conversion.lead_grouped'],
  'CONVERSATIONS':       ['onsite_conversion.messaging_conversation_started_7d'],
  'APP_INSTALLS':        ['app_install', 'mobile_app_install', 'omni_app_install'],
  'THRUPLAY':            ['__thruplay__'],
  'POST_ENGAGEMENT':     ['post_engagement'],
  'PAGE_LIKES':          ['like'],
  'REACH':               ['__impressions__'],
  'IMPRESSIONS':         ['__impressions__']
};

function av(arr, type) {
  if (!Array.isArray(arr)) return 0;
  const f = arr.find(a => a && a.action_type === type);
  return f ? (parseFloat(f.value) || 0) : 0;
}

function generalizeResults(item, optimizationGoal, purchaseCount, thruplayCount) {
  const types = OPTIMIZATION_GOAL_ACTION_MAP[optimizationGoal];
  if (!types) return purchaseCount;
  if (types[0] === '__thruplay__') return thruplayCount;
  if (types[0] === '__impressions__') return parseInt(item.impressions, 10) || 0;
  let sum = 0;
  for (const t of types) sum += av(item.actions, t);
  return sum;
}

/**
 * Xây dựng 37 cột cho sheet "data - by day" (Campaign level)
 */
function buildCampaignRow(item, campaignSettings, acc) {
  const accId = acc ? acc.id : (item.account_id || '');
  const accName = acc ? acc.name : (item.account_name || '');
  const roasValue = (item.purchase_roas && item.purchase_roas.length) ? (parseFloat(item.purchase_roas[0].value) || 0) : 0;
  const videoPlays = av(item.actions, 'video_view');
  const postEngagements = av(item.actions, 'post_engagement');
  const purchases = av(item.actions, 'omni_purchase') + av(item.actions, 'purchase');
  const blockedContacts = av(item.actions, 'onsite_conversion.messaging_block');
  const costPerMessage = av(item.cost_per_action_type, 'onsite_conversion.messaging_conversation_started_7d');
  const conversionValue = av(item.action_values, 'omni_purchase') + av(item.action_values, 'purchase');

  const landingPageViews = av(item.actions, 'landing_page_view');
  const initiateCheckouts = av(item.actions, 'omni_initiated_checkout') + av(item.actions, 'initiate_checkout');
  const thruplays = av(item.video_thruplay_watched_actions, 'video_view');
  const optimizationGoal = item.optimization_goal || '';
  const results = generalizeResults(item, optimizationGoal, purchases, thruplays);

  const video25  = av(item.video_p25_watched_actions, 'video_view');
  const video50  = av(item.video_p50_watched_actions, 'video_view');
  const video75  = av(item.video_p75_watched_actions, 'video_view');
  const video95  = av(item.video_p95_watched_actions, 'video_view');
  const video100 = av(item.video_p100_watched_actions, 'video_view');

  const impressions = parseInt(item.impressions, 10) || 0;
  const linkClicks = parseInt(item.inline_link_clicks, 10) || 0;
  const ctrLink = impressions > 0 ? (linkClicks / impressions) * 100 : 0;
  const frequency = parseFloat(item.frequency) || 0;
  const ctrAll = parseFloat(item.ctr) || 0;

  const name = item.campaign_name || '';
  const st = (campaignSettings && campaignSettings[name]) || {};

  const hookRate = impressions > 0 ? (videoPlays / impressions) * 100 : 0;
  const holdRate = videoPlays > 0 ? (thruplays / videoPlays) * 100 : 0;

  return [
    accId,
    accName,
    name,
    item.objective || '',
    item.attribution_setting || '',
    st.bid_strategy || st.bidStrategy || '',
    item.date_stop || '',
    st.daily_budget || st.dailyBudget || 0,
    item.engagement_rate_ranking || '',
    item.quality_ranking || '',
    frequency,
    parseFloat(item.cpm) || 0,
    parseInt(item.reach, 10) || 0,
    results,
    blockedContacts,
    parseFloat(item.spend) || 0,
    videoPlays,
    postEngagements,
    ctrAll,
    ctrLink,
    videoPlays,
    video25,
    video50,
    video75,
    video95,
    video100,
    costPerMessage,
    roasValue,
    conversionValue,
    purchases,
    item.conversion_rate_ranking || '',
    hookRate,
    holdRate,
    optimizationGoal,
    landingPageViews,
    initiateCheckouts,
    thruplays
  ];
}

/**
 * Xây dựng 38 cột cho sheet "data - adset - by day"
 */
function buildAdSetRow(item, adsetSettings, acc) {
  const base = buildCampaignRow(item, {}, acc);
  const adset = item.adset_name || '';
  const st = (adsetSettings && adsetSettings[adset]) ? adsetSettings[adset] : {};
  base[5] = st.bid_strategy || '';
  base[7] = st.daily_budget || 0;
  return [base[0], base[1], adset].concat(base.slice(2));
}

/**
 * Xây dựng 40 cột cho sheet "data - ad - by day"
 */
function buildAdRow(item, campaignSettings, acc) {
  const base = buildCampaignRow(item, campaignSettings, acc);
  return [base[0], base[1], item.ad_id || '', item.ad_name || '', item.adset_name || ''].concat(base.slice(2));
}

function isNonZeroInsight(item) {
  const imp = parseInt(item.impressions, 10) || 0;
  const spend = parseFloat(item.spend) || 0;
  const clicks = parseInt(item.clicks, 10) || 0;
  return imp > 0 || spend > 0 || clicks > 0;
}

module.exports = {
  buildCampaignRow,
  buildAdSetRow,
  buildAdRow,
  isNonZeroInsight
};

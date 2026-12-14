/**
 * lib/markets.js —— 渠道（market_id）唯一事实来源
 *
 * 只跟踪这 5 个安卓渠道，顺序固定：OPPO / vivo / 华为 / 小米 / 荣耀。
 * 采集、补全、diff、快照视图、前端筛选一律以本文件为准；
 * 应用宝(7)/豌豆荚(10) 及其他渠道在读取时被丢弃，不回写历史快照。
 */
const MARKETS = [
  { id: 5, name: 'OPPO' },
  { id: 4, name: 'vivo' },
  { id: 2, name: '华为' },
  { id: 3, name: '小米' },
  { id: 17, name: '荣耀' },
];
const QIMAI_MARKETS = MARKETS.filter((m) => m.id !== 17);
const MARKET_NAME = Object.fromEntries(MARKETS.map((m) => [m.id, m.name]));

function isTrackedMarket(id) {
  return Object.prototype.hasOwnProperty.call(MARKET_NAME, Number(id));
}

/** 规范顺序下的下标；未跟踪渠道一律排到最后 */
function marketRank(id) {
  const i = MARKETS.findIndex((m) => m.id === Number(id));
  return i < 0 ? 99 : i;
}

function trackedApps(apps) {
  return (apps || []).filter((a) => isTrackedMarket(a && a.market_id));
}

/**
 * 与 scripts/04-collect.js 的 summary 口径一致：
 * total_records = App×渠道条数；unique_apps = 去重包名数（含空串，与 04 相同）；
 * on_shelf / off_shelf 按 status_id 2 / 3 计数。
 */
function summarizeApps(apps) {
  const list = apps || [];
  const bundles = new Set(list.map((a) => a.bundle_id));
  return {
    total_records: list.length,
    unique_apps: bundles.size,
    on_shelf: list.filter((a) => a.status_id === 2).length,
    off_shelf: list.filter((a) => a.status_id === 3).length,
  };
}

module.exports = { MARKETS, QIMAI_MARKETS, MARKET_NAME, isTrackedMarket, marketRank, trackedApps, summarizeApps };

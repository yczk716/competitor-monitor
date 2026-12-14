const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { trackedApps, summarizeApps, QIMAI_MARKETS, MARKET_NAME } = require('./markets');

const SNAP_DROP = ['description', 'download_trend', 'download_days', 'download_trend7'];

function appReleaseTs(a) {
  if (!a) return 0;
  const rt = Number(a.last_release_time || 0);
  if (rt > 0) return rt;
  if (a.last_release_date) {
    const ms = Date.parse(String(a.last_release_date).slice(0, 10));
    if (!isNaN(ms) && ms > 0) return Math.floor(ms / 1000);
  }
  return 0;
}

function latestQimaiAppId(apps) {
  let bestAid = '';
  let bestTs = -1;
  let bestOn = -1;
  let bestTot = -1;
  for (const a of (apps || [])) {
    const aid = a && a.qimai_app_id ? String(a.qimai_app_id).trim() : '';
    if (!aid) continue;
    const ts = appReleaseTs(a);
    const on = a.status_id === 2 ? 1 : 0;
    const tot = typeof a.download_total === 'number' ? a.download_total : -1;
    if (
      !bestAid
      || ts > bestTs
      || (ts === bestTs && on > bestOn)
      || (ts === bestTs && on === bestOn && tot > bestTot)
    ) {
      bestAid = aid;
      bestTs = ts;
      bestOn = on;
      bestTot = tot;
    }
  }
  return bestAid;
}

function qimaiSamePubUrl(aid) {
  return aid ? `https://www.qimai.cn/andapp/samePubApp/appid/${encodeURIComponent(String(aid))}` : '';
}

/**
 * 渠道白名单：所有对外视图在读取时过滤掉非跟踪渠道（lib/markets.js 的 5 个安卓渠道），
 * 历史快照不回改。每个开发者的 apps 与 summary 一并按过滤后重算，保证口径一致。
 */
function filterSnapshot(snap) {
  if (!snap || !Array.isArray(snap.developers)) return snap;
  const out = Object.assign({}, snap);
  out.developers = snap.developers.map((d) => {
    const nd = Object.assign({}, d);
    const apps = trackedApps(d.apps);
    nd.apps = apps;
    // summary 按过滤后的 apps 重算：total_records/unique_apps/on_shelf/off_shelf 与明细一致
    if (d.summary || d.apps) nd.summary = summarizeApps(apps);
    const aid = latestQimaiAppId(apps);
    nd.page_url = aid
      ? qimaiSamePubUrl(aid)
      : (d.page_url && /\/samePubApp\/appid\//i.test(d.page_url) ? d.page_url : '');
    return nd;
  });
  return out;
}

function slimSnapshot(snap) {
  snap = filterSnapshot(snap);
  if (!snap || !Array.isArray(snap.developers)) return snap;
  const out = Object.assign({}, snap);
  out.developers = snap.developers.map((d) => {
    const nd = Object.assign({}, d);
    if (Array.isArray(d.apps)) {
      nd.apps = d.apps.map((a) => {
        const na = {};
        for (const k in a) if (SNAP_DROP.indexOf(k) < 0) na[k] = a[k];
        return na;
      });
    }
    return nd;
  });
  return out;
}

// 趋势数据独立成接口，键与前端项目对比页保持一致（bundle_id@market_id）
function buildTrends(snap) {
  const trends = {};
  snap = filterSnapshot(snap);
  if (!snap || !Array.isArray(snap.developers)) return trends;
  for (const d of snap.developers) {
    for (const a of d.apps || []) {
      if (!a || !a.bundle_id) continue;
      trends[a.bundle_id + '@' + a.market_id] = {
        t: a.download_trend || null,
        d: a.download_days || null,
        t7: a.download_trend7 || null,
      };
    }
  }
  return trends;
}

function overviewSnapshot(snap) {
  snap = filterSnapshot(snap);
  const out = Object.assign({}, snap, { _view: 'overview' });
  const totals = { records: 0, onShelf: 0, offShelf: 0, uniqueApps: 0, markets: [] };
  const bundles = new Set();
  const byName = {};
  out.developers = (snap.developers || []).map((d) => {
    for (const a of d.apps || []) {
      totals.records++;
      if (a.status_id === 2) totals.onShelf++;
      if (a.status_id === 3) totals.offShelf++;
      if (a.bundle_id) bundles.add(a.bundle_id);
      const name = a.market_name || MARKET_NAME[a.market_id] || ('渠道' + a.market_id);
      const market = byName[name] || (byName[name] = { on: 0, off: 0, id: a.market_id });
      if (a.status_id === 2) market.on++; else market.off++;
    }
    const meta = Object.assign({}, d);
    delete meta.apps;
    return meta;
  });
  totals.uniqueApps = bundles.size;
  // markets 固定输出七麦跟踪渠道、按规范顺序，0 也要出现
  totals.markets = QIMAI_MARKETS.map((m) => {
    const hit = byName[m.name];
    return { id: m.id, name: m.name, on: hit ? hit.on : 0, off: hit ? hit.off : 0 };
  });
  out.overview = totals;
  return out;
}

// 只保留最近访问快照的响应缓冲区，不长期保留解码后的大快照对象。
function createSnapshotCache(directory) {
  let version = '';
  const responses = new Map();
  const reading = new Map();

  async function get(date, view) {
    const file = path.join(directory, date + '.json');
    let stat;
    try { stat = await fs.promises.stat(file); } catch (e) {
      if (e.code === 'ENOENT') return null;
      throw e;
    }
    const key = [date, stat.mtimeMs, stat.ctimeMs, stat.size, stat.ino].join(':');
    if (key !== version) { version = key; responses.clear(); }
    if (responses.has(view)) return responses.get(view);

    const preparing = (async () => {
      let source = reading.get(key);
      if (!source) {
        source = fs.promises.readFile(file, 'utf8').then(JSON.parse);
        reading.set(key, source);
      }
      let snap;
      try { snap = await source; }
      finally { if (reading.get(key) === source) reading.delete(key); }
      const value = view === 'overview' ? overviewSnapshot(snap)
        : (view === 'trends' ? { date, trends: buildTrends(snap) }
          : (view === 'full' ? snap : slimSnapshot(snap)));
      const body = Buffer.from(JSON.stringify(value), 'utf8');
      return { body, encoded: new Map(), etag: 'W/"' + crypto.createHash('sha256').update(body).digest('base64url') + '"' };
    })();
    if (view !== 'full') responses.set(view, preparing);
    try { return await preparing; } catch (e) {
      if (responses.get(view) === preparing) responses.delete(view);
      throw e;
    }
  }
  return { get };
}

module.exports = { slimSnapshot, buildTrends, overviewSnapshot, createSnapshotCache };

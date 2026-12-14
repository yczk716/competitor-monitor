/**
 * 07-qimai-collect.js —— 采集监控主体的安卓 App 数据（七麦数据，完全独立于点点数据）
 *
 * 数据流（独立清单、独立项目、独立快照与报告，不读取也不修改任何点点数据）：
 *   1. 读取 config/watchlist-qimai.json 与 config/projects-qimai.json
 *   2. 结合历史七麦快照（data/snapshots-qimai/）+ 清单自带 seed_app_ids / seed_bundles，
 *      必要时按公司名直搜七麦 /search/android 发现并关联七麦 appid
 *   3. 查/缓存 bundle_id -> 七麦 appid（data/qimai-id-map.json）
 *   4. 拉取 /andapp/info（各渠道在架状态）、/andapp/downLoad（近7日分渠道下载量）、
 *      /andapp/baseinfo（版本号/简介/大小/累计下载）及 /andapp/samePubApp（发现同主体新包）
 *   5. 映射为平台规范渠道 ID（OPPO=5, vivo=4, 华为=2, 小米=3），
 *      写入 data/snapshots-qimai/YYYY-MM-DD.json 并触发 05-report.js 生成 reports-qimai/
 *
 * 运行模式（环境变量 QM_MODE 或 --mode=）：
 *   projects   —— 仅采集七麦「项目对比」关注包名（秒级完成，用于快速刷新对比与冒烟测试）
 *   developers —— 仅采集指定主体（QM_DEVELOPERS 逗号分隔名称或 developer_id）
 *   resume     —— 接着当天 data/snapshots-qimai/YYYY-MM-DD.json 续采未完成主体
 *   slice      —— 轮转批量采集（默认由 QM_SLICE_SIZE / QM_MAX_DEVS 控制）
 *   full       —— 全量遍历七麦监控清单（按 QM_MAX_DEVS 限制或全跑完）
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const {
  QM_TO_CM_MARKET,
  CM_TO_QM_MARKET,
  QimaiError,
  qimaiRequest,
  checkLogin,
} = require('../lib/qimai-client');
const qimaiPool = require('../lib/qimai-account-pool');
const credVault = require('../lib/cred-vault');
const { MARKET_NAME, trackedApps, summarizeApps } = require('../lib/markets');

const ROOT = path.resolve(__dirname, '..');
const SNAP_DIR_QM = path.join(ROOT, 'data', 'snapshots-qimai');
const REP_DIR_QM = path.join(ROOT, 'reports-qimai');
const ID_MAP_FILE = path.join(ROOT, 'data', 'qimai-id-map.json');
const PROG_FILE = path.join(ROOT, 'runtime', 'qimai-progress.json');
const SLICE_FILE = path.join(ROOT, 'runtime', 'qimai-slice-state.json');
const WATCHLIST_FILE = path.join(ROOT, 'config', 'watchlist-qimai.json');
const PROJECTS_FILE = path.join(ROOT, 'config', 'projects-qimai.json');

fs.mkdirSync(SNAP_DIR_QM, { recursive: true });
fs.mkdirSync(REP_DIR_QM, { recursive: true });
fs.mkdirSync(path.dirname(PROG_FILE), { recursive: true });

const BJ_OFFSET_MS = 8 * 3600 * 1000;
function bjDateStr(input) {
  const t = input === undefined ? Date.now() : Number(input);
  return new Date(t + BJ_OFFSET_MS).toISOString().slice(0, 10);
}
function bjMidnightSec(dateStr) {
  return Math.floor((Date.parse(dateStr + 'T00:00:00Z') - BJ_OFFSET_MS) / 1000);
}

const DATE = bjDateStr();
const TODAY_BJ_0_SEC = bjMidnightSec(DATE);
const md5 = (s) => crypto.createHash('md5').update(s, 'utf8').digest('hex');

const argMode = (process.argv.find((a) => a.startsWith('--mode=')) || '').split('=')[1];
const MODE = String(process.env.QM_MODE || argMode || 'slice').toLowerCase();
const qmSettings = qimaiPool.getSettings();
const SLICE_SIZE = Math.max(1, Number(process.env.QM_SLICE_SIZE || qmSettings.slice_size || 15));
const MAX_DEVS = Number(process.env.QM_MAX_DEVS || 0);
const FORCE_RUN = process.env.QM_FORCE === '1';
const SYNC_EVERY = Math.max(1, Number(process.env.QM_SYNC_EVERY || 5));
const ONLY_ONLINE = process.env.QM_ONLY_ONLINE !== '0';
const DO_DISCOVER = process.env.QM_DISCOVER !== '0';
const MISS_TTL_MS = 7 * 24 * 3600 * 1000;

const STATUS_NAME = { 1: '未上架', 2: '在架', 3: '已下架' };
const QM_TRACKED_IDS = [9, 8, 6, 4]; // OPPO, vivo, 华为, 小米

function readJson(file, dflt) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return dflt; }
}
function writeJsonAtomic(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(obj), 'utf8');
  fs.renameSync(tmp, file);
}
function latestSnapshotFile(dir, beforeDate = null) {
  if (!fs.existsSync(dir)) return null;
  const files = fs.readdirSync(dir)
    .filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f))
    .filter((f) => !beforeDate || f.slice(0, 10) < beforeDate)
    .sort();
  return files.length ? path.join(dir, files[files.length - 1]) : null;
}

function stripHtml(s) {
  return String(s || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function parseIntSafe(v) {
  if (typeof v === 'number' && Number.isFinite(v)) return Math.round(v);
  const s = String(v || '').replace(/,/g, '').trim();
  if (!s) return null;
  const m = /^(\d+(?:\.\d+)?)\s*(万|亿)?$/.exec(s);
  if (m) {
    const n = parseFloat(m[1]);
    if (m[2] === '万') return Math.round(n * 10000);
    if (m[2] === '亿') return Math.round(n * 100000000);
    return Math.round(n);
  }
  const digits = Number(s);
  return Number.isFinite(digits) && s !== '' ? Math.round(digits) : null;
}

function parseDateToSec(str) {
  if (!str) return 0;
  const s = String(str).trim();
  const m = /^(\d{4}-\d{2}-\d{2})(?:\s+(\d{2}:\d{2}:\d{2}))?/.exec(s);
  if (!m) return 0;
  const iso = `${m[1]}T${m[2] || '00:00:00'}+08:00`;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? Math.floor(t / 1000) : 0;
}

function writeProgress(p) {
  try {
    p.updated_at = new Date().toISOString();
    writeJsonAtomic(PROG_FILE, p);
  } catch (e) { /* ignore */ }
}

// ---------------------------------------------------------------- 主体与种子数据加载（仅使用七麦独立清单与历史七麦快照）
const watchlist = readJson(WATCHLIST_FILE, { developers: [] });
const projectsCfg = readJson(PROJECTS_FILE, { projects: [] });
const qmTodayPath = path.join(SNAP_DIR_QM, `${DATE}.json`);
const qmToday = readJson(qmTodayPath, null);
const qmPrevPath = latestSnapshotFile(SNAP_DIR_QM, DATE);
const qmPrev = qmPrevPath ? readJson(qmPrevPath, null) : null;

const normDevName = (s) => String(s || '').normalize('NFKC').trim().toLowerCase().replace(/[\s()（）.,，。·]+/g, '');
const qmDevSearchUrl = (name) => 'https://www.qimai.cn/search/android/search/' + encodeURIComponent(String(name || ''));
const qmSamePubUrl = (appId) => (appId
  ? `https://www.qimai.cn/andapp/samePubApp/appid/${encodeURIComponent(String(appId))}`
  : '');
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
function latestQimaiAppId(apps, seedAppIds) {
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
  if (bestAid) return bestAid;
  for (const s of (Array.isArray(seedAppIds) ? seedAppIds : [])) {
    const aid = String(s || '').trim();
    if (aid) return aid;
  }
  return '';
}
const qmDevPageUrl = (apps, seedAppIds) => qmSamePubUrl(latestQimaiAppId(apps, seedAppIds));
const qmAppPageUrl = (appId, name) => (appId
  ? `https://www.qimai.cn/andapp/baseinfo/appid/${encodeURIComponent(String(appId))}`
  : qmDevSearchUrl(name));

const idMap = readJson(ID_MAP_FILE, {});
let idMapDirty = false;
function getMappedAppId(bundleId) {
  const rec = idMap[bundleId];
  if (!rec) return { hit: false, appId: null };
  if (rec.app_id) return { hit: true, appId: String(rec.app_id) };
  if (rec.updated_at && (Date.now() - Date.parse(rec.updated_at)) < MISS_TTL_MS) {
    return { hit: true, appId: null };
  }
  return { hit: false, appId: null };
}
function setMappedAppId(bundleId, appId) {
  idMap[bundleId] = {
    app_id: appId ? String(appId) : null,
    updated_at: new Date().toISOString(),
  };
  idMapDirty = true;
}
function flushIdMap() {
  if (!idMapDirty) return;
  try {
    writeJsonAtomic(ID_MAP_FILE, idMap);
    idMapDirty = false;
  } catch (e) { /* ignore */ }
}

// 历史七麦快照按 developer_id 与 bundle_id 建索引（作为包名/AppID 种子、基础信息缓存及跨日沿用底本）
const qmSeedById = new Map();
const qmBundleToDev = new Map();
const qmBase = qmToday || qmPrev;
for (const d of (qmBase && qmBase.developers) || []) {
  const did = String(d.developer_id || md5(d.name)).toLowerCase();
  qmSeedById.set(did, d);
  for (const a of d.apps || []) {
    if (a && a.bundle_id && !qmBundleToDev.has(a.bundle_id)) {
      qmBundleToDev.set(a.bundle_id, { name: d.name, developer_id: did });
    }
  }
}
for (const w of watchlist.developers || []) {
  const did = String(w.developer_id || md5(w.name)).toLowerCase();
  for (const b of (Array.isArray(w.seed_bundles) ? w.seed_bundles : [])) {
    const sb = String(b || '').trim();
    if (sb && !qmBundleToDev.has(sb)) qmBundleToDev.set(sb, { name: w.name, developer_id: did });
  }
}
const qmPrevById = new Map();
for (const d of (qmPrev && qmPrev.developers) || []) {
  const did = String(d.developer_id || md5(d.name)).toLowerCase();
  qmPrevById.set(did, d);
}

// ---------------------------------------------------------------- 七麦单 App 采集
async function resolveQimaiAppId(bundleId, reqOpts, telemetry) {
  const cached = getMappedAppId(bundleId);
  if (cached.hit) return cached.appId;

  let appId = '';
  try {
    const r = await qimaiRequest('/search/checkHasBundleId', { search: bundleId }, reqOpts);
    appId = r && r.app_id ? String(r.app_id) : '';
  } catch (e) {
    if (e && (e.rateLimited || e.loggedOut)) throw e;
    if (!(e && e.notFound)) throw e;
  }

  if (!appId || appId === '0') {
    const sr = await qimaiRequest('/search/android', { search: bundleId, page: 1 }, reqOpts).catch((e) => {
      if (e && (e.rateLimited || e.loggedOut)) throw e;
      return null;
    });
    const list = (sr && Array.isArray(sr.appList)) ? sr.appList : [];
    const wantBundle = String(bundleId || '').trim().toLowerCase();
    // 严格要求包名精确一致，绝不能误取 list[0]（例如 com.xxx 搜索命中 Alibaba.com）
    const exact = list.find((it) => it && it.appInfo && String(it.appInfo.bundleId || '').trim().toLowerCase() === wantBundle);
    if (exact && exact.appInfo && exact.appInfo.appId) {
      appId = String(exact.appInfo.appId);
    }
  }
  setMappedAppId(bundleId, appId || null);
  if (telemetry) {
    if (appId) telemetry.resolved_apps++;
    else telemetry.not_found_apps++;
  }
  return appId || null;
}

function parseDownloadTable(dlData) {
  const table = (dlData && Array.isArray(dlData.table)) ? dlData.table : [];
  if (table.length <= 1) return {};
  const byQmMarket = {};
  for (const qmId of QM_TRACKED_IDS) byQmMarket[qmId] = [];

  for (let i = 1; i < table.length; i++) {
    const row = table[i];
    if (!row || !row.date) continue;
    const tsSec = Math.floor(Number(row.date) / 1000);
    if (!Number.isFinite(tsSec) || tsSec <= 0) continue;
    if (tsSec >= TODAY_BJ_0_SEC) continue; // 剔除当日未走完数据，与点点口径一致
    for (const qmId of QM_TRACKED_IDS) {
      const val = Number(row[String(qmId)] || 0);
      byQmMarket[qmId].push([tsSec, Number.isFinite(val) ? val : 0]);
    }
  }

  const out = {};
  for (const qmId of QM_TRACKED_IDS) {
    const pts = byQmMarket[qmId].sort((a, b) => a[0] - b[0]);
    if (!pts.length) continue;
    const days = pts.map((p) => bjDateStr(p[0] * 1000));
    const trend7 = pts.slice(-7);
    const sum7 = trend7.reduce((s, p) => s + p[1], 0);
    const yesterday = pts[pts.length - 1][1];
    out[qmId] = {
      download_trend: pts,
      download_days: days,
      download_trend7: trend7,
      download_7d: sum7,
      yesterday_download: yesterday,
      download_fetched_at: DATE,
    };
  }
  return out;
}

async function collectSingleApp(qimaiAppId, prevRecordsByKey, reqOpts, opts = {}) {
  const wrap = (records, publisherMatched, actualPub = '') => (
    opts.returnMeta ? { records, publisherMatched, actualPub } : records
  );
  let infoRes;
  try {
    infoRes = await qimaiRequest('/andapp/info', { appid: qimaiAppId }, reqOpts);
  } catch (e) {
    if (e && e.notFound) return wrap([], false, '');
    throw e;
  }
  const ai = (infoRes && infoRes.appInfo) || {};
  const actualPub = String(ai.publisher || (ai.company && ai.company.name) || '').trim();
  const matchedPub = !opts.expectedDeveloper || (!!actualPub && normDevName(actualPub) === normDevName(opts.expectedDeveloper));
  if (opts.expectedDeveloper && actualPub && !matchedPub) {
    console.log(`[qimai] 跳过主体不匹配 App: appid=${qimaiAppId} (${ai.app_name || ''}) 实际主体「${actualPub}」≠「${opts.expectedDeveloper}」`);
    return wrap([], false, actualPub);
  }
  const bundleId = String(ai.app_bundleid || '').trim();
  const marketList = Array.isArray(infoRes && infoRes.marketList) ? infoRes.marketList : [];

  // 只关注 OPPO(9) / vivo(8) / 华为(6) / 小米(4) 且 status 为 1(在架) 或 0(已下架)
  const trackedMarkets = marketList.filter((m) =>
    QM_TO_CM_MARKET[Number(m.marketId)] && (Number(m.status) === 1 || Number(m.status) === 0));

  if (!trackedMarkets.length) return wrap([], matchedPub, actualPub);

  const anyOnline = trackedMarkets.some((m) => Number(m.status) === 1);
  let dlByMarket = {};
  if (anyOnline) {
    const dlRes = await qimaiRequest('/andapp/downLoad', { appid: qimaiAppId }, reqOpts).catch((e) => {
      if (e && e.rateLimited) throw e;
      return null;
    });
    if (dlRes) dlByMarket = parseDownloadTable(dlRes);
  }

  // 主渠道（优先选有在架状态的渠道）用于拉取 baseinfo（版本号、包体大小、简介）
  const primaryQmMarket = Number(
    (trackedMarkets.find((m) => Number(m.status) === 1) || trackedMarkets[0]).marketId
  );
  const samplePrev = trackedMarkets
    .map((m) => prevRecordsByKey.get(`${bundleId}@${QM_TO_CM_MARKET[Number(m.marketId)]}`))
    .find(Boolean);

  const infoReleaseDate = String(ai.app_version_time || '').slice(0, 10);
  const needBaseInfo = anyOnline && (
    !samplePrev
    || !samplePrev.version
    || !samplePrev.description
    || (infoReleaseDate && samplePrev.last_release_date !== infoReleaseDate)
  );

  let baseAi = null;
  if (needBaseInfo) {
    const baseRes = await qimaiRequest('/andapp/baseinfo', {
      appid: qimaiAppId,
      market: primaryQmMarket,
    }, reqOpts).catch((e) => {
      if (e && e.rateLimited) throw e;
      return null;
    });
    baseAi = (baseRes && baseRes.appInfo) || null;
  }

  const releaseDateStr = String((baseAi && baseAi.app_version_time) || ai.app_version_time || '').slice(0, 10);
  const releaseTimeSec = parseDateToSec((baseAi && baseAi.app_version_time) || ai.app_version_time)
    || (samplePrev ? Number(samplePrev.last_release_time || 0) : 0);
  const version = (baseAi && baseAi.app_version) || (samplePrev && samplePrev.version) || '';
  const size = (baseAi && baseAi.app_size) || (samplePrev && samplePrev.size) || '';
  const description = baseAi && baseAi.app_brief
    ? stripHtml(baseAi.app_brief).slice(0, 600)
    : ((samplePrev && samplePrev.description) || '');
  const dlTotal = parseIntSafe((baseAi && baseAi.app_download_num) || ai.app_download_num);
  const genreRaw = (baseAi && baseAi.app_category) || ai.app_category || '';
  const genres = genreRaw && !/^暂无/.test(genreRaw)
    ? [genreRaw.replace(/（.*?）/g, '').trim()].filter(Boolean)
    : ((samplePrev && samplePrev.genres) || []);

  const records = [];
  for (const m of trackedMarkets) {
    const qmId = Number(m.marketId);
    const cmId = QM_TO_CM_MARKET[qmId];
    const statusId = Number(m.status) === 1 ? 2 : 3;
    const prevRec = prevRecordsByKey.get(`${bundleId}@${cmId}`);
    const dl = statusId === 2 ? dlByMarket[qmId] : null;

    const rec = {
      app_id: Number(qimaiAppId),
      app_key: 'qm_' + qimaiAppId,
      name: String((baseAi && baseAi.app_name) || ai.app_name || (prevRec && prevRec.name) || bundleId),
      bundle_id: bundleId || (prevRec && prevRec.bundle_id) || '',
      market_id: cmId,
      market_name: MARKET_NAME[cmId] || ('渠道' + cmId),
      status_id: statusId,
      status_name: STATUS_NAME[statusId],
      last_release_time: releaseTimeSec,
      last_release_date: releaseDateStr || (prevRec && prevRec.last_release_date) || '',
      genres,
      size: size ? String(size) : '',
      logo: String((baseAi && baseAi.app_icon) || ai.app_icon || (prevRec && prevRec.logo) || ''),
      version: String(version || ''),
      description,
      source: 'qimai',
      qimai_app_id: String(qimaiAppId),
    };

    if (dlTotal !== null) {
      rec.download_total = dlTotal;
      rec.download_total_at = DATE;
    } else if (prevRec && typeof prevRec.download_total === 'number') {
      rec.download_total = prevRec.download_total;
      rec.download_total_at = prevRec.download_total_at;
    }

    if (dl) {
      rec.yesterday_download = dl.yesterday_download;
      rec.download_fetched_at = dl.download_fetched_at;
      rec.download_avg30 = null;
      rec.download_trend = dl.download_trend;
      rec.download_days = dl.download_days;
      rec.download_7d = dl.download_7d;
      rec.download_trend7 = dl.download_trend7;
    } else if (prevRec && typeof prevRec.download_7d === 'number') {
      rec.yesterday_download = prevRec.yesterday_download;
      rec.download_fetched_at = prevRec.download_fetched_at;
      rec.download_stale = prevRec.download_fetched_at || (qmPrev && qmPrev.date) || '';
      rec.download_avg30 = prevRec.download_avg30 ?? null;
      rec.download_trend = prevRec.download_trend;
      rec.download_days = prevRec.download_days;
      rec.download_7d = prevRec.download_7d;
      rec.download_trend7 = prevRec.download_trend7;
    }

    records.push(rec);
  }
  return wrap(records, matchedPub, actualPub);
}

function developerSeedApps(dev) {
  const did = String(dev.developer_id || md5(dev.name)).toLowerCase();
  const qmSeed = qmSeedById.get(did);

  const prevByKey = new Map();
  const bundleSet = new Set();
  const appIds = new Set();

  for (const aid of (Array.isArray(dev.seed_app_ids) ? dev.seed_app_ids : [])) {
    const s = String(aid || '').trim();
    if (s) appIds.add(s);
  }
  for (const b of (Array.isArray(dev.seed_bundles) ? dev.seed_bundles : [])) {
    const s = String(b || '').trim();
    if (s) bundleSet.add(s);
  }
  if (qmSeed && Array.isArray(qmSeed.apps)) {
    for (const a of qmSeed.apps) {
      if (!a) continue;
      if (a.bundle_id) {
        prevByKey.set(`${a.bundle_id}@${a.market_id}`, a);
        if (!ONLY_ONLINE || a.status_id === 2) bundleSet.add(a.bundle_id);
      }
      if (a.qimai_app_id) appIds.add(String(a.qimai_app_id));
    }
  }
  return { prevByKey, bundles: [...bundleSet], knownAppIds: [...appIds] };
}

let shouldStop = false;

async function fetchSamePubAppIds(anchorAid, devName, reqOpts) {
  const ids = new Set([String(anchorAid)]);
  const wantNorm = normDevName(devName);
  let total = Infinity;
  let fetched = 0;
  for (let page = 1; page <= 10; page++) {
    if (shouldStop || fetched >= total) break;
    const sameRes = await qimaiRequest('/andapp/samePubApp', { appid: anchorAid, page }, reqOpts).catch((e) => {
      if (e && (e.rateLimited || e.loggedOut)) throw e;
      return null;
    });
    if (!sameRes) break;
    if (Number.isFinite(Number(sameRes.total)) && Number(sameRes.total) > 0) {
      total = Number(sameRes.total);
    }
    const list = Array.isArray(sameRes.samePubApps) ? sameRes.samePubApps : [];
    if (!list.length) break;
    fetched += list.length;
    for (const item of list) {
      if (item && item.appId && (!item.publisher || !wantNorm || normDevName(item.publisher) === wantNorm)) {
        ids.add(String(item.appId));
      }
    }
    // 若第一页已拿全（如 total=36, list.length=36）或七麦未分页返回少量数据，结束循环
    if (list.length >= total || list.length < 20) break;
  }
  return ids;
}

async function collectDeveloper(dev, forcedBundles = null, accountId = null, onStep = null, telemetry = null) {
  const reqOpts = accountId ? { accountId, noSync: true } : {};
  const did = String(dev.developer_id || md5(dev.name)).toLowerCase();
  const { prevByKey, bundles: seedBundles, knownAppIds } = developerSeedApps(dev);

  const collected = [];
  const touchedKeys = new Set();
  const pushRecs = (recs) => {
    for (const r of recs || []) {
      const k = `${r.bundle_id}@${r.market_id}`;
      touchedKeys.add(k);
      collected.push(r);
    }
  };

  if (forcedBundles && forcedBundles.length) {
    // 局部更新（如 projects 模式只指定包名）
    const targetAppIds = new Set();
    for (const b of forcedBundles) {
      if (shouldStop) break;
      if (onStep) onStep(b);
      const aid = await resolveQimaiAppId(b, reqOpts, telemetry);
      if (aid) targetAppIds.add(aid);
    }
    for (const aid of targetAppIds) {
      if (shouldStop) break;
      if (onStep) onStep('appid:' + aid);
      const recs = await collectSingleApp(aid, prevByKey, reqOpts, {});
      pushRecs(recs);
    }
  } else {
    // 主体模式：先精准定位 1 个属于该主体的七麦锚点 AppID，再用 /andapp/samePubApp 拉取该主体在七麦的全量原生 App
    let anchorAid = '';
    const alreadyCollected = new Map();
    const checkedAids = new Set();

    const tryVerifyAnchor = async (aid) => {
      if (!aid || checkedAids.has(aid) || shouldStop) return false;
      checkedAids.add(aid);
      if (onStep) onStep('anchor:' + aid);
      const res = await collectSingleApp(aid, prevByKey, reqOpts, { expectedDeveloper: dev.name, returnMeta: true });
      if (res && res.publisherMatched) {
        alreadyCollected.set(String(aid), res.records || []);
        anchorAid = String(aid);
        return true;
      }
      return false;
    };

    // 1) 优先验证已知七麦 AppID（只需验证 1 个）
    for (const aid of knownAppIds) {
      if (await tryVerifyAnchor(aid)) break;
    }
    // 2) 若无有效七麦 AppID，逐个用初始包名线索在七麦定位，命中第 1 个即停止遍历其余包名
    if (!anchorAid) {
      for (const b of seedBundles) {
        if (shouldStop) break;
        if (onStep) onStep(b);
        const aid = await resolveQimaiAppId(b, reqOpts, telemetry);
        if (await tryVerifyAnchor(aid)) break;
      }
    }
    // 3) 若包名线索均未命中，按主体公司名直搜七麦 /search/android 寻找锚点
    if (!anchorAid && !shouldStop && dev.name) {
      if (onStep) onStep('search:' + dev.name);
      const sr = await qimaiRequest('/search/android', { search: dev.name, page: 1 }, reqOpts).catch((e) => {
        if (e && (e.rateLimited || e.loggedOut)) throw e;
        return null;
      });
      const wantNorm = normDevName(dev.name);
      for (const item of (sr && Array.isArray(sr.appList) ? sr.appList : [])) {
        const info = item && item.appInfo;
        if (info && info.appId && (!wantNorm || normDevName(info.publisher) === wantNorm)) {
          if (await tryVerifyAnchor(String(info.appId))) break;
        }
      }
    }

    if (!anchorAid) {
      const qmPrevDev = qmPrevById.get(did);
      const apps = qmPrevDev ? trackedApps(qmPrevDev.apps) : [];
      return {
        name: dev.name,
        developer_id: did,
        page_url: qmDevPageUrl(apps, dev.seed_app_ids),
        note: dev.note || '',
        coverage: apps.length ? 'ok' : 'no_apps',
        summary: summarizeApps(apps),
        apps,
      };
    }

    // 通过 /andapp/samePubApp 获取该主体在七麦上的全部原生应用
    let targetAppIds = new Set([anchorAid]);
    if (DO_DISCOVER && !shouldStop) {
      if (onStep) onStep('samePub:' + anchorAid);
      targetAppIds = await fetchSamePubAppIds(anchorAid, dev.name, reqOpts);
    } else {
      for (const aid of knownAppIds) targetAppIds.add(String(aid));
    }

    for (const aid of targetAppIds) {
      if (shouldStop) break;
      if (alreadyCollected.has(aid)) {
        pushRecs(alreadyCollected.get(aid));
        continue;
      }
      if (onStep) onStep('appid:' + aid);
      const recs = await collectSingleApp(aid, prevByKey, reqOpts, { expectedDeveloper: dev.name });
      pushRecs(recs);
    }
  }

  // 如果是局部更新（如 projects 模式只指定了部分包名）或仅采在架，保留其余既有记录
  for (const [k, oldRec] of prevByKey) {
    if (!touchedKeys.has(k)) {
      if (forcedBundles || (ONLY_ONLINE && oldRec.status_id === 3)) {
        collected.push(oldRec);
      }
    }
  }

  const apps = trackedApps(collected);
  return {
    name: dev.name,
    developer_id: did,
    page_url: qmDevPageUrl(apps, dev.seed_app_ids),
    note: dev.note || '',
    coverage: apps.length ? 'ok' : 'no_apps',
    summary: summarizeApps(apps),
    apps,
  };
}

function buildTargetPlan() {
  const allWl = (watchlist.developers || []).map((d) => ({
    name: d.name,
    developer_id: String(d.developer_id || md5(d.name)).toLowerCase(),
    note: d.note || '',
    seed_app_ids: Array.isArray(d.seed_app_ids) ? d.seed_app_ids : [],
    seed_bundles: Array.isArray(d.seed_bundles) ? d.seed_bundles : [],
  }));

  if (MODE === 'projects') {
    const pkgByDev = new Map();
    const unmatched = [];
    const tokens = [];
    for (const p of projectsCfg.projects || []) {
      for (const t of p.packages || []) {
        const s = String(t || '').trim();
        if (s && !tokens.includes(s)) tokens.push(s);
      }
    }
    for (const tok of tokens) {
      const owner = qmBundleToDev.get(tok);
      if (owner) {
        const list = pkgByDev.get(owner.developer_id) || [];
        list.push(tok);
        pkgByDev.set(owner.developer_id, list);
      } else {
        unmatched.push(tok);
      }
    }
    const targets = [];
    for (const [did, pkgs] of pkgByDev) {
      const dev = allWl.find((d) => d.developer_id === did) || qmBundleToDev.get(pkgs[0]);
      targets.push({ dev, forcedBundles: pkgs });
    }
    if (unmatched.length) {
      targets.push({
        dev: { name: '项目对比关注应用', developer_id: md5('__projects__'), note: '项目对比包名直采' },
        forcedBundles: unmatched,
      });
    }
    return { allWl, targets, isSlice: false };
  }

  if (MODE === 'developers') {
    const raw = String(process.env.QM_DEVELOPERS || '');
    const wanted = new Set(raw.split(/[,，\n\r]+/).map((s) => s.trim()).filter(Boolean));
    const targets = allWl
      .filter((d) => wanted.has(d.name) || wanted.has(d.developer_id))
      .map((dev) => ({ dev, forcedBundles: null }));
    return { allWl, targets, isSlice: false };
  }

  if (MODE === 'resume') {
    const doneIds = new Set();
    for (const d of (qmToday && qmToday.developers) || []) {
      if (d && !d.stale && ['ok', 'no_apps', 'not_indexed'].includes(d.coverage)) {
        doneIds.add(String(d.developer_id || md5(d.name)).toLowerCase());
      }
    }
    let targets = allWl.filter((d) => !doneIds.has(d.developer_id)).map((dev) => ({ dev, forcedBundles: null }));
    if (MAX_DEVS > 0) targets = targets.slice(0, MAX_DEVS);
    return { allWl, targets, isSlice: false };
  }

  if (MODE === 'slice') {
    const state = readJson(SLICE_FILE, { cursor: 0 });
    const n = MAX_DEVS > 0 ? MAX_DEVS : SLICE_SIZE;
    const total = allWl.length;
    const start = total ? (Number(state.cursor || 0) % total) : 0;
    const picked = [];
    for (let i = 0; i < Math.min(n, total); i++) {
      picked.push(allWl[(start + i) % total]);
    }
    return {
      allWl,
      targets: picked.map((dev) => ({ dev, forcedBundles: null })),
      isSlice: true,
      nextCursor: total ? ((start + picked.length) % total) : 0,
    };
  }

  // full
  let targets = allWl.map((dev) => ({ dev, forcedBundles: null }));
  if (MAX_DEVS > 0) targets = targets.slice(0, MAX_DEVS);
  return { allWl, targets, isSlice: false };
}

function buildSnapshotObject(allWl, updatedById, partial, reason = '') {
  const baseDevs = new Map();
  for (const d of ((qmToday || qmPrev || {}).developers || [])) {
    const did = String(d.developer_id || md5(d.name)).toLowerCase();
    baseDevs.set(did, d);
  }

  const developers = [];
  const seen = new Set();
  for (const w of allWl) {
    seen.add(w.developer_id);
    if (updatedById.has(w.developer_id)) {
      developers.push(updatedById.get(w.developer_id));
    } else if (baseDevs.has(w.developer_id)) {
      const old = baseDevs.get(w.developer_id);
      const apps = trackedApps(old.apps);
      developers.push(Object.assign({}, old, {
        apps,
        page_url: qmDevPageUrl(apps, w.seed_app_ids),
        summary: summarizeApps(apps),
        stale: old.coverage === 'ok' ? (old.stale || true) : old.stale,
        coverage: old.coverage || 'pending',
      }));
    } else {
      developers.push({
        name: w.name,
        developer_id: w.developer_id,
        page_url: qmDevPageUrl([], w.seed_app_ids),
        note: w.note || '',
        coverage: 'pending',
        summary: summarizeApps([]),
        apps: [],
      });
    }
  }
  // 虚拟主体（如项目对比中不在监控清单内的包名）
  for (const [did, dev] of updatedById) {
    if (!seen.has(did)) developers.push(dev);
  }
  for (const [did, old] of baseDevs) {
    if (!seen.has(did) && !updatedById.has(did)) developers.push(old);
  }

  const staleDevs = developers.filter((d) => d.stale || d.coverage === 'pending').length;
  return {
    date: DATE,
    source: 'qimai',
    generated_at: new Date().toISOString(),
    partial: !!partial,
    ...(partial && staleDevs ? {
      stale: {
        count: staleDevs,
        since: (qmPrev && qmPrev.date) || DATE,
        reason: reason || '轮转/局部采集中，未更新主体沿用上次七麦数据',
      },
    } : {}),
    developers,
  };
}

function tryAutoRelogin(accountId) {
  const cred = credVault.getCred('qimai', accountId);
  if (!cred) return { ok: false, reason: '未保存该账号凭据' };
  const ipCd = qimaiPool.getIpCooldown();
  if (ipCd.active) return { ok: false, reason: `出口 IP 风控冷却中（剩 ${ipCd.remain_min}m）` };
  try {
    console.log(`[qimai] 尝试使用托管账密自动重登 ${accountId}…`);
    const out = execFileSync(process.execPath, [path.join(__dirname, '08-qimai-login.js')], {
      cwd: ROOT,
      timeout: 45000,
      encoding: 'utf8',
      env: Object.assign({}, process.env, {
        QM_LOGIN_ACCOUNT: accountId,
        QM_LOGIN_USER: cred.user,
        QM_LOGIN_PASS: cred.pass,
      }),
    });
    const lines = String(out || '').trim().split(/\r?\n/).filter(Boolean);
    for (let i = lines.length - 1; i >= 0; i--) {
      try { return JSON.parse(lines[i]); } catch (_) { /* ignore */ }
    }
    return { ok: false, reason: '自动重登未返回有效状态' };
  } catch (e) {
    return { ok: false, reason: e.message || '自动重登异常' };
  }
}

async function ensureUsableLogin(accountId) {
  let login = await checkLogin(false, accountId);
  if (!login.logged_in && credVault.hasCred('qimai', accountId).saved && !qimaiPool.getIpCooldown().active) {
    const re = tryAutoRelogin(accountId);
    if (re && re.ok && re.status) return re.status;
    login = await checkLogin(false, accountId);
  }
  return login;
}

async function main() {
  const egressLabel = qmSettings.proxy_url ? qimaiPool.maskProxyUrl(qmSettings.proxy_url) : '服务器直连';
  console.log(`[qimai] 启动采集 mode=${MODE} date=${DATE} only_online=${ONLY_ONLINE}`);
  console.log(`[qimai] 节奏配置：间隔 ${qmSettings.min_gap_ms}ms / 每批 ${SLICE_SIZE} 家 / 出口：${egressLabel}`);

  const ipCd = qimaiPool.getIpCooldown();
  if (ipCd.active && !FORCE_RUN) {
    const msg = `当前出口 IP（${ipCd.banip || ipCd.proxy_key}）处于七麦风控冷却中（剩约 ${ipCd.remain_min} 分钟），已暂停发起请求以免刷新封禁计时`;
    console.error('[qimai] IP_COOLDOWN ' + msg);
    writeProgress({
      phase: 'paused',
      step: 'auth',
      phase_label: '七麦出口 IP 风控冷却中',
      started_at: new Date().toISOString(),
      date: DATE,
      egress: egressLabel,
      pacing: { min_gap_ms: qmSettings.min_gap_ms, slice_size: SLICE_SIZE },
      collect: { total_devs: 0, done_devs: 0, records_done: 0, records_est: 0 },
      stats: { resolved_apps: 0, not_found_apps: 0, errors: 0, rate_limits: 1 },
      items: [],
      last_error: msg,
    });
    process.exit(4);
  }

  const preferredId = String(process.env.QM_ACCOUNT || '').trim();
  let activeAcct = preferredId ? qimaiPool.getAccount(preferredId) : qimaiPool.pickNextUsable([]);
  if (!activeAcct) activeAcct = qimaiPool.getAccount(preferredId);
  if (!activeAcct) {
    console.error('[qimai] LOGIN_REQUIRED 七麦账号池没有可用账号');
    process.exit(2);
  }

  const triedAccounts = new Set([activeAcct.id]);
  let login = await ensureUsableLogin(activeAcct.id);
  while (!login.logged_in) {
    console.log(`[qimai] 账号 ${activeAcct.id}（${activeAcct.label}）不可用：${login.reason || '未登录'}`);
    const next = qimaiPool.pickNextUsable([...triedAccounts]);
    if (!next) break;
    activeAcct = next;
    triedAccounts.add(activeAcct.id);
    login = await ensureUsableLogin(activeAcct.id);
  }
  if (!login.logged_in) {
    console.error('[qimai] LOGIN_REQUIRED ' + (login.reason || '七麦账号池所有账号均未登录或受限'));
    process.exit(2);
  }
  console.log(`[qimai] 使用账号 ${activeAcct.id}（${activeAcct.label}）· ${login.username}（VIP=${login.isVip}）`);

  const plan = buildTargetPlan();
  if (!plan.targets.length) {
    console.log('[qimai] 没有待采集的目标主体');
    return;
  }
  console.log(`[qimai] 待采集主体数：${plan.targets.length}（总清单 ${plan.allWl.length}）`);

  const stats = { resolved_apps: 0, not_found_apps: 0, errors: 0, rate_limits: 0 };
  const prog = {
    phase: 'collect',
    step: 'collect',
    phase_label: `七麦采集中（${MODE}）`,
    started_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    date: DATE,
    mode: MODE,
    egress: egressLabel,
    pacing: { min_gap_ms: qmSettings.min_gap_ms, slice_size: SLICE_SIZE },
    active_account: { id: activeAcct.id, label: activeAcct.label, username: login.username || '' },
    current_dev: '',
    current_bundle: '',
    collect: {
      total_devs: plan.targets.length,
      done_devs: 0,
      records_done: 0,
      records_est: plan.targets.reduce((n, t) => {
        const s = qmSeedById.get(t.dev.developer_id);
        return n + ((s && s.apps && s.apps.length) || 0);
      }, 0),
    },
    stats,
    items: plan.targets.map((t) => {
      const s = qmSeedById.get(t.dev.developer_id);
      return {
        name: t.dev.name,
        developer_id: t.dev.developer_id,
        state: 'pending',
        records: 0,
        records_est: (s && s.apps && s.apps.length) || 0,
      };
    }),
    last_error: '',
  };
  writeProgress(prog);

  const updatedById = new Map();
  const prunedIds = new Set();
  const syncedMetaById = new Map();
  const AUTO_PRUNE = MODE !== 'projects' && process.env.QM_AUTO_PRUNE !== '0';
  let interrupted = false;
  let rateLimited = false;
  let stopReason = '';

  const onSignal = (sig) => {
    interrupted = true;
    shouldStop = true;
    stopReason = `手动暂停采集（${sig}）`;
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);

  for (let i = 0; i < plan.targets.length; i++) {
    if (interrupted) break;
    const { dev, forcedBundles } = plan.targets[i];
    const item = prog.items[i];
    item.state = 'running';
    prog.current_dev = dev.name;
    prog.current_bundle = '';
    writeProgress(prog);

    try {
      const resDev = await collectDeveloper(
        dev,
        forcedBundles,
        activeAcct.id,
        (b) => { prog.current_bundle = b; writeProgress(prog); },
        stats
      );
      if (interrupted) {
        item.state = 'aborted';
        break;
      }
      if (AUTO_PRUNE && resDev.coverage === 'no_apps' && (!resDev.apps || resDev.apps.length === 0)) {
        prunedIds.add(resDev.developer_id);
        item.state = 'no_apps';
        item.records = 0;
        item.reason = '已自动从七麦监控清单清理（无在架或无关联应用）';
        prog.collect.done_devs++;
        console.log(`[qimai] (${i + 1}/${plan.targets.length}) ${resDev.name} -> 0 条，已标记自动清理`);
      } else {
        updatedById.set(resDev.developer_id, resDev);
        if (MODE !== 'projects' && resDev.coverage === 'ok' && resDev.apps && resDev.apps.length > 0) {
          const seedAppIds = [...new Set(resDev.apps.map((a) => a && a.qimai_app_id).filter(Boolean).map(String))];
          const seedBundles = [...new Set(resDev.apps.map((a) => a && a.bundle_id).filter(Boolean).map(String))];
          syncedMetaById.set(resDev.developer_id, {
            seed_app_ids: seedAppIds,
            seed_bundles: seedBundles,
            qimai_app_count: resDev.summary && resDev.summary.unique_apps ? resDev.summary.unique_apps : seedAppIds.length,
            qimai_synced_at: new Date().toISOString(),
          });
        }
        item.state = resDev.coverage === 'ok' ? 'ok' : (resDev.coverage || 'ok');
        item.records = (resDev.apps || []).length;
        prog.collect.done_devs++;
        prog.collect.records_done += item.records;
        console.log(`[qimai] (${i + 1}/${plan.targets.length}) ${resDev.name} -> ${item.records} 条 (${resDev.coverage})`);
      }
    } catch (e) {
      if (e instanceof QimaiError && e.ipBanned) {
        stats.rate_limits++;
        rateLimited = true;
        stopReason = e.message;
        item.state = 'aborted';
        prog.last_error = e.message;
        console.error(`[qimai] 检测到七麦网络/账号异常（${e.code}），已自动暂停采集并保存进度：${e.message}`);
        break;
      }
      if (e instanceof QimaiError && e.loggedOut) {
        console.log(`[qimai] 账号 ${activeAcct.id} 会话失效，尝试重登或切换账号…`);
        const relog = await ensureUsableLogin(activeAcct.id);
        if (relog.logged_in) {
          i--;
          continue;
        }
        const next = qimaiPool.pickNextUsable([...triedAccounts]);
        if (next) {
          const nextLogin = await ensureUsableLogin(next.id);
          if (nextLogin.logged_in) {
            activeAcct = next;
            triedAccounts.add(next.id);
            prog.active_account = { id: activeAcct.id, label: activeAcct.label, username: nextLogin.username || '' };
            i--;
            continue;
          }
          triedAccounts.add(next.id);
        }
        rateLimited = true;
        stopReason = e.message;
        item.state = 'login_required';
        prog.last_error = e.message;
        break;
      }
      if (e instanceof QimaiError && e.rateLimited) {
        stats.rate_limits++;
        qimaiPool.markLimited(activeAcct.id, e.message, 60);
        const next = qimaiPool.pickNextUsable([...triedAccounts]);
        if (next) {
          const nextLogin = await ensureUsableLogin(next.id);
          if (nextLogin.logged_in) {
            console.log(`[qimai] 账号 ${activeAcct.id} 触发限流，切换至 ${next.id}（${next.label} · ${nextLogin.username}）继续…`);
            activeAcct = next;
            triedAccounts.add(next.id);
            prog.active_account = { id: activeAcct.id, label: activeAcct.label, username: nextLogin.username || '' };
            i--;
            continue;
          }
          triedAccounts.add(next.id);
        }
        rateLimited = true;
        stopReason = e.message;
        item.state = 'aborted';
        prog.last_error = e.message;
        console.error(`[qimai] 触发限流且无其他可用七麦账号，已自动暂停并保存进度：${e.message}`);
        break;
      }
      stats.errors++;
      item.state = 'collect_error';
      prog.last_error = `${dev.name}: ${e.message}`;
      console.error(`[qimai] 采集异常 (${dev.name}): ${e.message}`);
    }

    writeProgress(prog);
    if ((i + 1) % SYNC_EVERY === 0) {
      const partialSnap = buildSnapshotObject(plan.allWl, updatedById, true);
      writeJsonAtomic(qmTodayPath, partialSnap);
      flushIdMap();
    }
  }

  prog.step = 'save';
  prog.current_dev = '';
  prog.current_bundle = '';
  writeProgress(prog);
  flushIdMap();

  if (prunedIds.size > 0 || syncedMetaById.size > 0) {
    try {
      const latestWl = readJson(WATCHLIST_FILE, { developers: [] });
      latestWl.developers = (latestWl.developers || [])
        .filter((d) => !prunedIds.has(String(d.developer_id || md5(d.name)).toLowerCase()))
        .map((d) => {
          const id = String(d.developer_id || md5(d.name)).toLowerCase();
          const meta = syncedMetaById.get(id);
          return meta ? Object.assign({}, d, meta) : d;
        });
      writeJsonAtomic(WATCHLIST_FILE, latestWl);
      if (prunedIds.size > 0) {
        console.log(`[qimai] 自动清理无应用/失效主体 ${prunedIds.size} 家，剩余 ${latestWl.developers.length} 家`);
      }
      if (syncedMetaById.size > 0) {
        console.log(`[qimai] 已回写 ${syncedMetaById.size} 家主体的七麦原生应用种子与数量`);
      }
    } catch (e) {
      console.error('[qimai] 更新七麦监控清单失败：' + e.message);
    }
    if (prunedIds.size > 0) {
      plan.allWl = plan.allWl.filter((d) => !prunedIds.has(d.developer_id));
      if (qmToday && Array.isArray(qmToday.developers)) {
        qmToday.developers = qmToday.developers.filter((d) => !prunedIds.has(String(d.developer_id || md5(d.name)).toLowerCase()));
      }
      if (qmPrev && Array.isArray(qmPrev.developers)) {
        qmPrev.developers = qmPrev.developers.filter((d) => !prunedIds.has(String(d.developer_id || md5(d.name)).toLowerCase()));
      }
    }
  }

  const allDone = !interrupted && !rateLimited && (
    MODE === 'full' || (MODE === 'resume' && updatedById.size === plan.targets.length)
  );
  const finalSnap = buildSnapshotObject(
    plan.allWl,
    updatedById,
    !allDone,
    stopReason || (MODE === 'slice' ? '七麦轮转采集（每次更新部分主体）' : (MODE === 'projects' ? '七麦项目对比快采' : ''))
  );
  writeJsonAtomic(qmTodayPath, finalSnap);
  console.log(`>>> 七麦快照已保存: ${qmTodayPath}（本轮更新 ${updatedById.size} 家）`);

  if (plan.isSlice && updatedById.size > 0) {
    writeJsonAtomic(SLICE_FILE, {
      cursor: plan.nextCursor,
      last_date: DATE,
      last_updated: updatedById.size,
      updated_at: new Date().toISOString(),
    });
  }

  if (updatedById.size > 0) {
    prog.step = 'report';
    prog.phase = 'report';
    prog.phase_label = '生成七麦变更报告…';
    writeProgress(prog);
    try {
      execFileSync(process.execPath, [path.join(__dirname, '05-report.js'), '--source=qimai'], {
        cwd: ROOT,
        env: { ...process.env, CM_SOURCE: 'qimai' },
        stdio: 'inherit',
      });
    } catch (e) {
      console.error('[qimai] 生成报告失败：' + e.message);
    }
  }

  if (interrupted || rateLimited) {
    prog.phase = 'paused';
    prog.step = 'paused';
    prog.phase_label = interrupted ? '七麦采集已手动暂停' : '七麦采集已自动暂停（风控/登录异常）';
    if (stopReason && !prog.last_error) prog.last_error = stopReason;
  } else {
    prog.phase = 'done';
    prog.step = 'done';
    prog.phase_label = '七麦采集完成';
  }
  writeProgress(prog);

  if (rateLimited) process.exit(4);
  if (interrupted) process.exit(130);
}

main().catch((e) => {
  console.error('[qimai] FATAL:', e && e.stack ? e.stack : e);
  process.exit(1);
});

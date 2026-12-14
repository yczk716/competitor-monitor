/**
 * server.js —— 七麦竞品监控平台服务端
 *
 * 零外部依赖，仅用 Node 原生模块。
 * 启动：node server.js
 */
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const { spawn, exec, execFile } = require('child_process');
const { QIMAI_MARKETS, trackedApps } = require('./lib/markets');
const { diffDev } = require('./lib/diff');
const { createSnapshotCache } = require('./lib/snapshot-view');
const { EDGE_EXE } = require('./lib/browser');
const qimaiClient = require('./lib/qimai-client');
const qimaiPool = require('./lib/qimai-account-pool');
const credVault = require('./lib/cred-vault');

const ROOT = __dirname;
const WEB_DIR = path.join(ROOT, 'web');
const SNAP_DIR_QM = path.join(ROOT, 'data', 'snapshots-qimai');
const REP_DIR_QM = path.join(ROOT, 'reports-qimai');
const CFG_FILE_QM = path.join(ROOT, 'config', 'watchlist-qimai.json');
const PROJ_FILE_QM = path.join(ROOT, 'config', 'projects-qimai.json');
const QM_PROG_FILE = path.join(ROOT, 'runtime', 'qimai-progress.json');
const QM_LAST_TASK_FILE = path.join(ROOT, 'runtime', 'qimai-last-task.json');

fs.mkdirSync(SNAP_DIR_QM, { recursive: true });
fs.mkdirSync(REP_DIR_QM, { recursive: true });

const PORT = Number(process.env.CM_PORT || 8899);
const HOST = process.env.CM_HOST || '127.0.0.1';
const LAN_MODE = !['127.0.0.1', 'localhost', '::1'].includes(HOST);
const ACCESS_TOKEN = process.env.CM_ACCESS_TOKEN || '';
const PUBLIC_URL = process.env.CM_PUBLIC_URL || '';

// 访客（非本机来源且无口令）只允许纯读取接口
const VISITOR_ALLOW = new Set([
  '/api/meta',
  '/api/snapshot',
  '/api/trends',
  '/api/diff',
  '/api/report',
  '/api/collect/overview',
  '/api/qimai/task',
  '/api/qimai/progress',
  '/api/qimai/status',
]);

function isLocalRequest(req) {
  const a = (req.socket && req.socket.remoteAddress) || '';
  return a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1';
}

function tokenOf(req, u) {
  const h = req.headers['x-cm-token'];
  if (h) return String(h);
  const c = req.headers.cookie || '';
  const m = /(?:^|;\s*)cm_token=([^;]+)/.exec(c);
  if (m) { try { return decodeURIComponent(m[1]); } catch (e) { return m[1]; } }
  if (u && u.searchParams && u.searchParams.get('t')) return u.searchParams.get('t');
  return '';
}

function hasToken(req, u) {
  if (!ACCESS_TOKEN) return true;
  return tokenOf(req, u) === ACCESS_TOKEN;
}

function fullAccess(req, u) {
  return isLocalRequest(req) || hasToken(req, u);
}

function lanAddresses() {
  const out = [];
  const nics = os.networkInterfaces();
  Object.keys(nics).forEach((name) => {
    (nics[name] || []).forEach((n) => {
      if (n.family === 'IPv4' && !n.internal) out.push({ name, address: n.address });
    });
  });
  return out;
}

const LOCAL_MODULES = path.join(ROOT, 'node_modules');
const NODE_ROOT = path.resolve(path.dirname(process.execPath), '..', '..');
const NODE_PATH = fs.existsSync(LOCAL_MODULES)
  ? LOCAL_MODULES
  : path.join(NODE_ROOT, 'workspace', 'node_modules');

const md5 = (s) => crypto.createHash('md5').update(s, 'utf8').digest('hex');

// ---------------------------------------------------------------- 工具
function readJSON(file, dflt) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return dflt; }
}
function writeJSON(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}
function bjDateStr() {
  return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
}
function listDates() {
  if (!fs.existsSync(SNAP_DIR_QM)) return [];
  return fs.readdirSync(SNAP_DIR_QM)
    .filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f))
    .map((f) => f.replace('.json', ''))
    .sort();
}
function loadWatchlist() {
  return readJSON(CFG_FILE_QM, { developers: [], options: {} });
}
function saveWatchlist(cfg) {
  writeJSON(CFG_FILE_QM, cfg);
}
function wlDevId(d) {
  return String(d.developer_id || md5(d.name)).toLowerCase();
}
function blankQimaiProgress() {
  return {
    phase: 'idle',
    phase_label: '',
    started_at: '',
    updated_at: '',
    date: '',
    collect: { total_devs: 0, done_devs: 0, records_done: 0, records_est: 0 },
    items: [],
    last_error: '',
  };
}

// ---------------------------------------------------------------- 项目（折线图分组）
function loadProjects() {
  const c = readJSON(PROJ_FILE_QM, { projects: [] });
  return Array.isArray(c.projects) ? c : { projects: [] };
}
function saveProjects(c) {
  writeJSON(PROJ_FILE_QM, c);
}
function normProject(p, prev) {
  const arr = (v) => (Array.isArray(v) ? v.map((x) => String(x).trim()).filter(Boolean) : []);
  const name = String((p && p.name) || '').trim();
  if (!name) return { error: '项目名不能为空' };
  const packages = arr(p && p.packages);
  if (!packages.length) return { error: '至少要填一个目标包名' };
  return {
    value: {
      id: (prev && prev.id) || crypto.randomBytes(4).toString('hex'),
      name,
      packages,
      markets: arr(p && p.markets),
      note: String((p && p.note) || '').trim(),
      created_at: (prev && prev.created_at) || new Date().toISOString(),
      updated_at: new Date().toISOString(),
    },
  };
}

// ---------------------------------------------------------------- 七麦主体批量解析
const LINE_MARKER = /^[\s\-–—_*+>]+|^[\s]*[（(]?\d+[.、)）\]】]\s*|^[\s]*[•·‧∙●○◦▪▫‣⁃※★☆→]+\s*/;
const URL_IN_TEXT = /https?:\/\/[^\s<>"']+/i;
const TRAILING_PUNCT = /[)\]）】>，。、,;；:：!！?？"'”’]+$/;

function parseQimaiWatchEntries(text) {
  const out = [];
  const seen = new Set();
  for (const line of String(text || '').split(/[\r\n]+/)) {
    const raw = line.replace(LINE_MARKER, '').trim();
    if (!raw || raw.startsWith('#')) continue;
    const item = { input: raw, kind: 'name', src: 'name', name: '', developer_id: '', error: null };
    const urlM = URL_IN_TEXT.exec(raw);
    if (urlM) {
      const urlStr = urlM[0].replace(TRAILING_PUNCT, '');
      const qmM = /(?:\/appid\/|[?&]appid=)(\d{4,10})/i.exec(urlStr);
      if (/qimai\.cn/i.test(urlStr) && qmM) {
        item.kind = 'qimai_app';
        item.src = 'url';
        item.qimai_app_id = qmM[1];
      } else {
        item.kind = 'qimai_app';
        item.src = 'url';
        item.error = '请粘贴包含 appid 的七麦应用链接（如 qimai.cn/andapp/baseinfo/appid/12345）';
      }
    } else if (/^\d{4,10}$/.test(raw)) {
      item.kind = 'qimai_app';
      item.src = 'id';
      item.qimai_app_id = raw;
    } else if (/^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z0-9_]+){2,}$/.test(raw)) {
      item.kind = 'bundle';
      item.src = 'bundle';
      item.bundle_id = raw;
    } else {
      item.name = raw;
      item.developer_id = md5(raw);
    }
    const dedupKey = item.qimai_app_id ? ('qm:' + item.qimai_app_id)
      : (item.bundle_id ? ('pkg:' + item.bundle_id) : (item.developer_id || 'name:' + item.name));
    if (seen.has(dedupKey)) { item.error = item.error || '本批次内重复'; item.duplicate_in_batch = true; }
    seen.add(dedupKey);
    out.push(item);
  }
  return out;
}

function decorate(items) {
  const wl = loadWatchlist().developers || [];
  const ids = new Set(wl.map(wlDevId));
  const names = new Set(wl.map((d) => d.name));
  return items.map((it) => {
    const dup = names.has(it.name) || (it.developer_id && ids.has(String(it.developer_id).toLowerCase()));
    return Object.assign({}, it, { in_list: !!dup });
  });
}

// ---------------------------------------------------------------- 变更对比
const DIFF_APP_FIELDS = [
  'name', 'bundle_id', 'app_id', 'qimai_app_id', 'market_id', 'market_name', 'version', 'logo', 'size',
  'genres', 'last_release_date', 'last_release_time', 'status_id', 'status_name',
  'description', 'yesterday_download', 'download_7d',
];
const DIFF_APP_FIELDS_LITE = [
  'name', 'bundle_id', 'app_id', 'qimai_app_id', 'market_id', 'market_name', 'version', 'logo',
  'last_release_date', 'last_release_time', 'status_id', 'status_name',
];
const DIFF_DESC_CAP = 300;

function slimApp(a, lite) {
  if (!a) return a;
  const o = {};
  for (const k of (lite ? DIFF_APP_FIELDS_LITE : DIFF_APP_FIELDS)) if (a[k] !== undefined) o[k] = a[k];
  if (!lite && typeof o.description === 'string' && o.description.length > DIFF_DESC_CAP) {
    o.description = o.description.slice(0, DIFF_DESC_CAP);
  }
  return o;
}

function slimDiff(out) {
  for (const d of out.developers || []) {
    d.added = (d.added || []).map((a) => slimApp(a, true));
    d.removed = (d.removed || []).map((a) => Object.assign(slimApp(a, true),
      { yesterday_download: a.yesterday_download, download_7d: a.download_7d }));
    d.updated = (d.updated || []).map((u) => Object.assign({}, u, { app: slimApp(u.app), old: slimApp(u.old) }));
    d.statusChanged = (d.statusChanged || []).map((s) => Object.assign({}, s, { app: slimApp(s.app, true), old: slimApp(s.old, true) }));
    d.renamed = (d.renamed || []).map((r) => Object.assign({}, r, { app: slimApp(r.app, true), old: slimApp(r.old, true) }));
  }
  return out;
}

const diffCache = new Map();
function snapStamp(date) {
  if (!date || date === 'none') return 0;
  try { return fs.statSync(path.join(SNAP_DIR_QM, date + '.json')).mtimeMs; } catch (e) { return 0; }
}

function buildDiff(fromDate, toDate) {
  const ckey = fromDate + '|' + toDate;
  const k1 = snapStamp(toDate);
  const k2 = snapStamp(fromDate);
  const hit = diffCache.get(ckey);
  if (hit && hit.k1 === k1 && hit.k2 === k2 && k1) return hit.data;
  const cur = readJSON(path.join(SNAP_DIR_QM, toDate + '.json'), null);
  if (!cur) return null;
  const useBaseline = !fromDate || fromDate === 'none';
  const prev = useBaseline ? null : readJSON(path.join(SNAP_DIR_QM, fromDate + '.json'), null);
  const out = {
    curFile: toDate + '.json',
    prevFile: prev ? fromDate + '.json' : null,
    isBaseline: !prev,
    total: 0,
    developers: [],
  };
  for (const dev of cur.developers) {
    const pd = prev ? prev.developers.find((d) => d.developer_id === dev.developer_id) : null;
    if (!prev) {
      out.developers.push({
        name: dev.name, developer_id: dev.developer_id, summary: dev.summary,
        added: [], removed: [], updated: [], statusChanged: [], renamed: [],
      });
      continue;
    }
    const it = diffDev(dev, pd);
    it.name = dev.name;
    it.developer_id = dev.developer_id;
    it.summary = dev.summary;
    out.total += it.added.length + it.removed.length + it.updated.length +
      it.statusChanged.length + it.renamed.length;
    out.developers.push(it);
  }
  const slimmed = slimDiff(out);
  diffCache.clear();
  diffCache.set(ckey, { k1, k2, data: slimmed });
  return slimmed;
}

// ---------------------------------------------------------------- 压缩与响应工具
const ZCACHE_MAX = 12;
const zcache = new Map();
function compressCached(body, algo) {
  const key = algo + ':' + crypto.createHash('md5').update(body).digest('hex');
  const hit = zcache.get(key);
  if (hit) return Promise.resolve(hit);
  return new Promise((resolve) => {
    const done = (err, out) => {
      if (err || !out) return resolve(null);
      if (zcache.size >= ZCACHE_MAX) zcache.delete(zcache.keys().next().value);
      zcache.set(key, out);
      resolve(out);
    };
    if (algo === 'br') {
      zlib.brotliCompress(body, {
        params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: body.length },
      }, done);
    } else {
      zlib.gzip(body, { level: 6 }, done);
    }
  });
}

function send(res, code, obj, prepared) {
  let body;
  try {
    body = prepared ? prepared.body : Buffer.from(JSON.stringify(obj), 'utf8');
  } catch (e) {
    res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('JSON 序列化失败');
  }
  const head = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
  if (prepared) {
    head['Cache-Control'] = 'private, no-cache';
    head.ETag = prepared.etag;
    head.Vary = 'Accept-Encoding';
    const tags = String((res.req && res.req.headers['if-none-match']) || '').split(/\s*,\s*/);
    if (tags.includes(prepared.etag) || tags.includes('*')) {
      res.writeHead(304, head);
      return res.end();
    }
  }
  const ae = String((res.req && res.req.headers && res.req.headers['accept-encoding']) || '');
  let algo = '';
  if (body.length >= 1024) {
    if (/\bbr\b/i.test(ae)) algo = 'br';
    else if (/\bgzip\b/i.test(ae)) algo = 'gzip';
  }
  if (!algo) {
    res.writeHead(code, Object.assign({}, head, { 'Content-Length': body.length }));
    return res.end(body);
  }
  let compressed = prepared && prepared.encoded.get(algo);
  if (!compressed) {
    compressed = compressCached(body, algo);
    if (prepared) prepared.encoded.set(algo, compressed);
  }
  compressed.then((out) => {
    if (!out) {
      res.writeHead(code, Object.assign({}, head, { 'Content-Length': body.length }));
      return res.end(body);
    }
    res.writeHead(code, Object.assign({}, head, {
      'Content-Encoding': algo,
      'Vary': 'Accept-Encoding',
      'Content-Length': out.length,
    }));
    res.end(out);
  }).catch(() => { try { res.end(); } catch (e) { /* ignore */ } });
}

function sendText(res, code, text) {
  res.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end(text);
}

const snapshotViewsQimai = createSnapshotCache(SNAP_DIR_QM);

// ---------------------------------------------------------------- 七麦采集任务运行器
const qimaiTask = Object.assign({
  running: false,
  mode: null,
  startedAt: null,
  finishedAt: null,
  ok: null,
  partial: false,
  code: null,
  log: [],
}, readJSON(QM_LAST_TASK_FILE, {}) || {});
qimaiTask.running = false;
let qimaiChild = null;
let qimaiLoginCache = { at: 0, data: null };

function saveQimaiTask() {
  try { writeJSON(QM_LAST_TASK_FILE, qimaiTask); } catch (e) { /* ignore */ }
}
function pushQimaiLog(line) {
  qimaiTask.log.push(line);
  if (qimaiTask.log.length > 300) qimaiTask.log = qimaiTask.log.slice(-300);
}
function qimaiResumableInfo() {
  const today = bjDateStr();
  const snap = readJSON(path.join(SNAP_DIR_QM, today + '.json'), null);
  if (!snap || !Array.isArray(snap.developers)) return { available: false, done: 0, total: 0, remaining: 0 };
  const total = snap.developers.length;
  const done = snap.developers.filter((d) => d && !d.stale && ['ok', 'no_apps', 'not_indexed'].includes(d.coverage)).length;
  const remaining = Math.max(0, total - done);
  return {
    available: !!snap.partial && remaining > 0,
    date: today,
    done,
    total,
    remaining,
    pct: total ? Math.round((done / total) * 100) : 0,
  };
}

function startQimaiCollect(opts = {}) {
  if (qimaiTask.running) return { ok: false, code: 409, error: '七麦采集任务正在运行中' };
  const mode = String(opts.mode || 'slice').toLowerCase();
  const developers = String(opts.developers || '').trim();
  const maxDevs = Number(opts.max_devs || 0) || 0;
  if (mode === 'developers' && !developers) {
    return { ok: false, code: 400, error: '请填写要采集的主体名称或 developer_id' };
  }

  qimaiTask.running = true;
  qimaiTask.mode = mode;
  qimaiTask.startedAt = new Date().toISOString();
  qimaiTask.finishedAt = null;
  qimaiTask.ok = null;
  qimaiTask.partial = false;
  qimaiTask.code = null;
  qimaiTask.log = [];
  saveQimaiTask();

  const env = Object.assign({}, process.env, { QM_MODE: mode });
  if (developers) env.QM_DEVELOPERS = developers;
  if (maxDevs > 0) env.QM_MAX_DEVS = String(maxDevs);
  if (opts.account) env.QM_ACCOUNT = String(opts.account).trim();
  if (opts.force) env.QM_FORCE = '1';

  const child = spawn(process.execPath, [path.join(ROOT, 'scripts', '07-qimai-collect.js')], {
    cwd: ROOT,
    env,
  });
  qimaiChild = child;

  let buf = '';
  const onData = (chunk) => {
    buf += String(chunk || '');
    const lines = buf.split(/\r?\n/);
    buf = lines.pop() || '';
    for (const ln of lines) {
      if (ln) pushQimaiLog(ln);
    }
  };
  child.stdout.on('data', onData);
  child.stderr.on('data', onData);
  child.on('close', (code) => {
    if (buf.trim()) pushQimaiLog(buf.trim());
    qimaiChild = null;
    qimaiTask.running = false;
    qimaiTask.finishedAt = new Date().toISOString();
    qimaiTask.code = code;
    qimaiTask.ok = code === 0;
    qimaiTask.partial = code === 4 || code === 130;
    saveQimaiTask();
  });
  child.on('error', (err) => {
    pushQimaiLog('[err] ' + err.message);
    qimaiChild = null;
    qimaiTask.running = false;
    qimaiTask.finishedAt = new Date().toISOString();
    qimaiTask.code = -1;
    qimaiTask.ok = false;
    saveQimaiTask();
  });
  return { ok: true, started: true, mode };
}

function readBody(req) {
  return new Promise((resolve) => {
    let b = '';
    req.on('data', (c) => { b += c; if (b.length > 1e6) req.destroy(); });
    req.on('end', () => {
      try { resolve(JSON.parse(b || '{}')); } catch (e) { resolve({}); }
    });
  });
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function serveStatic(res, pathname) {
  const p = pathname === '/' ? '/index.html' : pathname;
  const file = path.join(WEB_DIR, path.normalize(p).replace(/^[\\/]+/, ''));
  if (!file.startsWith(WEB_DIR)) return sendText(res, 403, 'forbidden');
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
    return sendText(res, 404, 'not found: ' + p);
  }
  const stat = fs.statSync(file);
  const headers = {
    'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
    'Cache-Control': 'no-cache',
    'Vary': 'Accept-Encoding',
    ETag: 'W/"' + stat.mtimeMs + '-' + stat.size + '"',
  };
  if (String((res.req && res.req.headers['if-none-match']) || '').split(/\s*,\s*/).includes(headers.ETag)) {
    res.writeHead(304, headers);
    return res.end();
  }
  const ae = String((res.req && res.req.headers['accept-encoding']) || '');
  const algo = stat.size >= 1024 ? (/\bbr\b/i.test(ae) ? 'br' : (/\bgzip\b/i.test(ae) ? 'gzip' : '')) : '';
  if (!algo) { res.writeHead(200, headers); return fs.createReadStream(file).pipe(res); }
  fs.readFile(file, (err, body) => {
    if (err) return sendText(res, 500, 'file unavailable');
    compressCached(body, algo).then((compressed) => {
      if (compressed) headers['Content-Encoding'] = algo;
      res.writeHead(200, Object.assign(headers, { 'Content-Length': (compressed || body).length }));
      res.end(compressed || body);
    }).catch(() => sendText(res, 500, 'compression failed'));
  });
}

// ---------------------------------------------------------------- API
async function api(req, res, u) {
  const q = u.searchParams;

  if (ACCESS_TOKEN && !hasToken(req, u)) {
    return send(res, 401, { error: '需要访问口令', need_token: true });
  }
  if (!fullAccess(req, u) && !VISITOR_ALLOW.has(u.pathname)) {
    return send(res, 403, {
      error: '访客只读：' + u.pathname + ' 只能在服务所在机器上执行',
      readonly: true,
    });
  }

  switch (u.pathname) {
    case '/api/meta': {
      const cfg = loadWatchlist();
      const dates = listDates();
      return send(res, 200, {
        source: 'qimai',
        watchlist: (cfg.developers || []).map((d) => ({ ...d, developer_id: wlDevId(d) })),
        options: cfg.options || {},
        projects: loadProjects().projects,
        dates,
        markets: QIMAI_MARKETS,
        latestDate: dates[dates.length - 1] || null,
        running: qimaiTask.running,
        qimai_running: qimaiTask.running,
        readonly: !fullAccess(req, u),
        lan_mode: LAN_MODE,
        public_url: PUBLIC_URL,
        share_urls: (LAN_MODE && !PUBLIC_URL && isLocalRequest(req))
          ? lanAddresses().map((a) => 'http://' + a.address + ':' + PORT)
          : [],
      });
    }

    case '/api/snapshot': {
      const date = q.get('date') || listDates().slice(-1)[0];
      if (!date) return send(res, 404, { error: '没有快照数据' });
      const view = q.get('full') === '1' ? 'full' : (q.get('view') === 'overview' ? 'overview' : 'slim');
      const prepared = await snapshotViewsQimai.get(date, view);
      if (!prepared) return send(res, 404, { error: '快照不存在：' + date });
      return send(res, 200, null, prepared);
    }

    case '/api/trends': {
      const date = q.get('date') || listDates().slice(-1)[0];
      if (!date) return send(res, 404, { error: '没有快照数据' });
      const prepared = await snapshotViewsQimai.get(date, 'trends');
      if (!prepared) return send(res, 404, { error: '快照不存在：' + date });
      return send(res, 200, null, prepared);
    }

    case '/api/diff': {
      const ds = listDates();
      const to = q.get('to') || ds.slice(-1)[0];
      if (!to) return send(res, 404, { error: '没有快照数据' });
      let from = q.get('from');
      if (from === null || from === '' || from === undefined) {
        const i = ds.indexOf(to);
        from = i > 0 ? ds[i - 1] : 'none';
      }
      const d = buildDiff(from, to);
      if (!d) return send(res, 404, { error: '快照不存在：' + to });
      if (q.get('summary') === '1') {
        return send(res, 200, {
          curFile: d.curFile, prevFile: d.prevFile, isBaseline: d.isBaseline, total: d.total, _summary: true,
        });
      }
      return send(res, 200, d);
    }

    case '/api/report': {
      const date = q.get('date') || listDates().slice(-1)[0];
      if (!date) return send(res, 404, { error: '没有报告' });
      const file = path.join(REP_DIR_QM, date + '.md');
      if (!fs.existsSync(file)) return send(res, 404, { error: '报告不存在：' + date });
      return send(res, 200, { date, source: 'qimai', markdown: fs.readFileSync(file, 'utf8') });
    }

    case '/api/watchlist': {
      if (req.method !== 'POST') return send(res, 405, { error: 'method not allowed' });
      const body = await readBody(req);
      const cfg = loadWatchlist();
      cfg.developers = cfg.developers || [];
      const action = body.action || q.get('action');

      const mergeSeeds = (entry, srcObj) => {
        if (!srcObj) return false;
        let changed = false;
        const addIds = Array.isArray(srcObj.seed_app_ids) ? srcObj.seed_app_ids : [];
        const addPkgs = Array.isArray(srcObj.seed_bundles) ? srcObj.seed_bundles : [];
        if (addIds.length) {
          const cur = new Set((Array.isArray(entry.seed_app_ids) ? entry.seed_app_ids : []).map(String));
          for (const v of addIds) {
            const s = String(v || '').trim();
            if (s && !cur.has(s)) { cur.add(s); changed = true; }
          }
          if (cur.size) entry.seed_app_ids = [...cur];
        }
        if (addPkgs.length) {
          const cur = new Set((Array.isArray(entry.seed_bundles) ? entry.seed_bundles : []).map(String));
          for (const v of addPkgs) {
            const s = String(v || '').trim();
            if (s && !cur.has(s)) { cur.add(s); changed = true; }
          }
          if (cur.size) entry.seed_bundles = [...cur];
        }
        return changed;
      };

      if (action === 'add-batch') {
        const items = Array.isArray(body.items) ? body.items : [];
        if (!items.length) return send(res, 400, { error: '没有待添加的条目' });

        const added = [], skipped = [];
        let dirty = false;
        const existIds = new Set(cfg.developers.map(wlDevId));
        const existNames = new Set(cfg.developers.map((d) => d.name));
        for (const it of items) {
          const name = String((it && it.name) || '').trim();
          const did = String((it && it.developer_id) || '').trim().toLowerCase() || (name ? md5(name) : '');
          const finalName = name || (did ? '未命名主体-' + did.slice(0, 8) : '');
          if (!finalName) { skipped.push({ name: '', reason: '既无名称也无 ID' }); continue; }

          if (existNames.has(finalName) || (did && existIds.has(did))) {
            const existing = cfg.developers.find((d) => d.name === finalName || wlDevId(d) === did);
            if (existing && mergeSeeds(existing, it)) {
              dirty = true;
              added.push(existing.name + '（补充种子）');
            } else {
              skipped.push({ name: finalName, reason: '已在监控清单中' });
            }
            continue;
          }

          const entry = {
            name: finalName,
            note: String((it && it.note) || '').trim(),
            ...(did ? { developer_id: did } : {}),
          };
          mergeSeeds(entry, it);
          cfg.developers.push(entry);
          existNames.add(finalName);
          if (did) existIds.add(did);
          added.push(finalName);
          dirty = true;
        }
        if (dirty) saveWatchlist(cfg);
        return send(res, 200, {
          ok: true, source: 'qimai', added_count: added.length, skipped_count: skipped.length,
          added, skipped, developers: cfg.developers,
        });
      }

      if (action === 'prune-empty') {
        const dates = listDates();
        if (!dates.length) {
          return send(res, 200, {
            ok: true, source: 'qimai', removed_count: 0, removed: [],
            remaining_count: cfg.developers.length, developers: cfg.developers,
          });
        }
        const latestDate = dates[dates.length - 1];
        const latestFile = path.join(SNAP_DIR_QM, latestDate + '.json');
        const latestSnap = readJSON(latestFile, null);
        if (!latestSnap || !Array.isArray(latestSnap.developers)) {
          return send(res, 200, {
            ok: true, source: 'qimai', removed_count: 0, removed: [],
            remaining_count: cfg.developers.length, developers: cfg.developers,
          });
        }
        const latestById = new Map(latestSnap.developers.map((d) => [String(d.developer_id || md5(d.name || '')).toLowerCase(), d]));
        const removed = [];
        const removedIds = new Set();
        const kept = [];
        for (const w of cfg.developers) {
          const id = wlDevId(w);
          const cur = latestById.get(id);
          const curApps = cur ? trackedApps(cur.apps || []).length : 0;
          const curCov = cur ? (cur.coverage || '') : '';
          const isZeroInvalid = !!(cur && curApps === 0 && ['not_indexed', 'no_apps', 'ok'].includes(curCov));
          if (isZeroInvalid) {
            removed.push(w.name);
            removedIds.add(id);
          } else {
            kept.push(w);
          }
        }
        if (removed.length) {
          cfg.developers = kept;
          saveWatchlist(cfg);
          latestSnap.developers = latestSnap.developers.filter((d) => {
            const id = String(d.developer_id || md5(d.name || '')).toLowerCase();
            return !removedIds.has(id);
          });
          writeJSON(latestFile, latestSnap);
        }
        return send(res, 200, {
          ok: true, source: 'qimai', removed_count: removed.length, removed,
          remaining_count: cfg.developers.length, developers: cfg.developers,
        });
      }

      const name = String(body.name || '').trim();
      if (!name) return send(res, 400, { error: '主体名不能为空' });

      if (action === 'add') {
        const did = String(body.developer_id || '').trim().toLowerCase() || md5(name);
        if (cfg.developers.some((d) => d.name === name || wlDevId(d) === did)) {
          return send(res, 409, { error: '该主体已在监控清单中' });
        }
        const entry = { name, note: String(body.note || '').trim() };
        if (did !== md5(name)) entry.developer_id = did;
        mergeSeeds(entry, body);
        cfg.developers.push(entry);
        saveWatchlist(cfg);
        return send(res, 200, { ok: true, source: 'qimai', developer_id: did, developers: cfg.developers });
      }
      if (action === 'update') {
        const d = cfg.developers.find((x) => x.name === name);
        if (!d) return send(res, 404, { error: '未找到该主体' });
        if (body.note !== undefined) d.note = String(body.note || '').trim();
        if (body.new_name) d.name = String(body.new_name).trim();
        saveWatchlist(cfg);
        return send(res, 200, { ok: true, source: 'qimai', developers: cfg.developers });
      }
      if (action === 'remove') {
        const before = cfg.developers.length;
        cfg.developers = cfg.developers.filter((d) => d.name !== name);
        if (cfg.developers.length === before) return send(res, 404, { error: '未找到该主体' });
        saveWatchlist(cfg);
        return send(res, 200, { ok: true, source: 'qimai', developers: cfg.developers });
      }
      return send(res, 400, { error: '未知操作：' + action });
    }

    case '/api/import-dev-url': {
      if (req.method !== 'POST') return send(res, 405, { error: 'method not allowed' });
      const body = await readBody(req);
      const items = parseQimaiWatchEntries(body.text);
      if (!items.length) return send(res, 400, { error: '没有解析到任何条目' });
      const needResolve = items.filter((x) => (x.kind === 'qimai_app' || x.kind === 'bundle') && !x.error);
      const wantResolve = body.resolve !== false && needResolve.length > 0;
      if (wantResolve) {
        const acct = qimaiPool.pickNextUsable([]) || (qimaiPool.listAccounts().accounts || [])[0];
        const reqOpts = acct ? { accountId: acct.id, noSync: true } : {};
        for (const it of needResolve) {
          try {
            let aid = it.qimai_app_id || '';
            if (!aid && it.bundle_id) {
              const chk = await qimaiClient.qimaiRequest('/search/checkHasBundleId', { search: it.bundle_id }, reqOpts).catch(() => null);
              aid = (chk && chk.app_id) ? String(chk.app_id) : '';
              if (!aid) {
                const sr = await qimaiClient.qimaiRequest('/search/android', { search: it.bundle_id, page: 1 }, reqOpts).catch(() => null);
                const wantPkg = String(it.bundle_id || '').trim().toLowerCase();
                const exact = (sr && Array.isArray(sr.appList) ? sr.appList : [])
                  .find((x) => x && x.appInfo && String(x.appInfo.bundleId || '').trim().toLowerCase() === wantPkg);
                if (exact && exact.appInfo && exact.appInfo.appId) aid = String(exact.appInfo.appId);
              }
            }
            if (!aid) { it.error = '七麦未收录该包名或 AppID'; continue; }
            const info = await qimaiClient.qimaiRequest('/andapp/info', { appid: aid }, reqOpts);
            const ai = (info && info.appInfo) || {};
            const pub = String(ai.publisher || (ai.company && ai.company.name) || '').trim();
            if (!pub) { it.error = '该应用未返回主体（开发商）名称'; continue; }
            it.name = pub;
            it.developer_id = md5(pub);
            it.qimai_app_id = aid;
            it.seed_app_ids = [aid];
            if (ai.app_bundleid) it.seed_bundles = [String(ai.app_bundleid).trim()];
            else if (it.bundle_id) it.seed_bundles = [it.bundle_id];
            it.indexed = true;
          } catch (e) {
            it.error = (e && e.message) || '七麦接口解析失败';
          }
        }
      }
      return send(res, 200, { ok: true, source: 'qimai', resolved: wantResolve, items: decorate(items) });
    }

    case '/api/projects': {
      if (req.method !== 'POST') return send(res, 405, { error: 'method not allowed' });
      const body = await readBody(req);
      const store = loadProjects();
      const action = body.action || q.get('action');

      if (action === 'save') {
        const id = String((body.id || (body.project && body.project.id) || '')).trim();
        const prev = id ? store.projects.find((x) => x.id === id) : null;
        const r = normProject(body.project, prev);
        if (r.error) return send(res, 400, { error: r.error });
        if (prev) Object.assign(prev, r.value);
        else store.projects.push(r.value);
        saveProjects(store);
        return send(res, 200, { ok: true, source: 'qimai', project: r.value, projects: store.projects });
      }
      if (action === 'remove') {
        const id = String(body.id || '').trim();
        const before = store.projects.length;
        store.projects = store.projects.filter((x) => x.id !== id);
        if (store.projects.length === before) return send(res, 404, { error: '未找到该项目' });
        saveProjects(store);
        return send(res, 200, { ok: true, source: 'qimai', projects: store.projects });
      }
      if (action === 'reorder') {
        const ids = Array.isArray(body.ids) ? body.ids.map(String) : [];
        const byId = new Map(store.projects.map((x) => [x.id, x]));
        const next = ids.map((i) => byId.get(i)).filter(Boolean);
        store.projects.forEach((x) => { if (ids.indexOf(x.id) < 0) next.push(x); });
        store.projects = next;
        saveProjects(store);
        return send(res, 200, { ok: true, source: 'qimai', projects: store.projects });
      }
      return send(res, 400, { error: '未知操作：' + action });
    }

    case '/api/md5': {
      const name = q.get('name') || '';
      if (!name) return send(res, 400, { error: 'name 必填' });
      return send(res, 200, { name, developer_id: md5(name) });
    }

    case '/api/lookup': {
      const word = (q.get('word') || '').trim();
      if (!word) return send(res, 400, { error: 'word 必填' });
      const acct = qimaiPool.pickNextUsable([]) || (qimaiPool.listAccounts().accounts || [])[0];
      const reqOpts = acct ? { accountId: acct.id, noSync: true } : {};
      const apps = [];
      const seenAid = new Set();
      const pushApp = (aid, name, pub, marketName, bundleId = '') => {
        if (!aid || seenAid.has(aid)) return;
        seenAid.add(aid);
        const devName = String(pub || '').trim();
        apps.push({
          name: String(name || devName || aid),
          bundle_id: String(bundleId || ''),
          app_id: Number(aid) || aid,
          qimai_app_id: String(aid),
          developer_name: devName,
          developer_id: devName ? md5(devName) : '',
          developer_md5_ok: !!devName,
          market_name: String(marketName || '安卓'),
          qimai_url: `https://www.qimai.cn/andapp/baseinfo/appid/${encodeURIComponent(String(aid))}`,
        });
      };
      if (/^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z0-9_]+){2,}$/.test(word)) {
        const chk = await qimaiClient.qimaiRequest('/search/checkHasBundleId', { search: word }, reqOpts).catch(() => null);
        if (chk && chk.app_id) {
          const info = await qimaiClient.qimaiRequest('/andapp/info', { appid: String(chk.app_id) }, reqOpts).catch(() => null);
          const ai = (info && info.appInfo) || {};
          pushApp(String(chk.app_id), ai.app_name, ai.publisher || (ai.company && ai.company.name), '包名直查', ai.app_bundleid || word);
        }
      }
      const sr = await qimaiClient.qimaiRequest('/search/android', { search: word, page: 1 }, reqOpts).catch((e) => {
        if (e && e.notFound) return null;
        throw e;
      });
      for (const item of ((sr && Array.isArray(sr.appList) ? sr.appList : []).slice(0, 12))) {
        const info = item && item.appInfo;
        if (!info || !info.appId) continue;
        pushApp(String(info.appId), info.appName, info.publisher, item.market || '安卓', info.bundleId || '');
      }
      return send(res, 200, { source: 'qimai', word, apps: apps.slice(0, 12) });
    }

    case '/api/qimai/status': {
      const sync = q.get('sync') === '1' || q.get('force') === '1';
      const wantAcct = String(q.get('account') || '').trim() || null;
      const list = qimaiPool.listAccounts();
      const activeAcct = list.accounts.find((a) => a.id === list.active_id) || list.accounts[0];
      if (!sync && !wantAcct && qimaiLoginCache.data && (Date.now() - qimaiLoginCache.at) < 60000) {
        return send(res, 200, Object.assign({}, qimaiLoginCache.data, {
          pool: {
            active_id: list.active_id,
            active_label: activeAcct ? activeAcct.label : list.active_id,
            usable: list.usable,
            total: list.total,
          },
        }));
      }
      const st = await qimaiClient.checkLogin(sync, wantAcct);
      const listAfter = qimaiPool.listAccounts();
      const activeAfter = listAfter.accounts.find((a) => a.id === listAfter.active_id) || listAfter.accounts[0];
      if (!wantAcct) qimaiLoginCache = { at: Date.now(), data: st };
      return send(res, 200, Object.assign({}, st, {
        ip_cooldown: qimaiPool.getIpCooldown(),
        pool: {
          active_id: listAfter.active_id,
          active_label: activeAfter ? activeAfter.label : listAfter.active_id,
          usable: listAfter.usable,
          total: listAfter.total,
        },
      }));
    }

    case '/api/qimai/settings': {
      if (req.method === 'GET') {
        return send(res, 200, {
          ok: true,
          settings: qimaiPool.getSettingsPublic(),
          ip_cooldown: qimaiPool.getIpCooldown(),
        });
      }
      if (req.method === 'POST') {
        const b = await readBody(req);
        if (b && b.action === 'clear-ip-cooldown') {
          const cd = qimaiPool.clearIpCooldown();
          qimaiLoginCache = { at: 0, data: null };
          return send(res, 200, {
            ok: true,
            settings: qimaiPool.getSettingsPublic(),
            ip_cooldown: cd,
          });
        }
        const r = qimaiPool.saveSettings(b || {});
        if (!r.ok) return send(res, 400, r);
        qimaiLoginCache = { at: 0, data: null };
        return send(res, 200, r);
      }
      return send(res, 405, { error: 'method not allowed' });
    }

    case '/api/qimai/accounts': {
      if (req.method === 'GET') {
        return send(res, 200, Object.assign({
          ok: true,
          settings: qimaiPool.getSettingsPublic(),
          ip_cooldown: qimaiPool.getIpCooldown(),
        }, qimaiPool.listAccounts()));
      }
      if (req.method === 'POST') {
        const b = await readBody(req);
        const action = String((b && b.action) || q.get('action') || 'add').trim();
        const id = String((b && b.id) || '').trim();
        if (action === 'activate') {
          if (!id) return send(res, 400, { error: 'id 必填' });
          const r = qimaiPool.setActiveAccount(id);
          if (!r.ok) return send(res, 400, r);
          qimaiLoginCache = { at: 0, data: null };
          return send(res, 200, Object.assign({ ok: true }, r, qimaiPool.listAccounts()));
        }
        if (action === 'update') {
          if (!id) return send(res, 400, { error: 'id 必填' });
          const patch = {};
          if (b.label !== undefined) patch.label = b.label;
          if (b.cookie !== undefined) patch.cookie = b.cookie;
          const r = qimaiPool.updateAccount(id, patch);
          if (!r.ok) return send(res, 400, r);
          qimaiLoginCache = { at: 0, data: null };
          let status = null;
          if (b.cookie !== undefined && String(b.cookie).trim()) {
            status = await qimaiClient.checkLogin(false, id);
          }
          return send(res, 200, Object.assign({ ok: true, status }, qimaiPool.listAccounts()));
        }
        if (action === 'sync-cdp') {
          if (!id) return send(res, 400, { error: 'id 必填' });
          const status = await qimaiClient.checkLogin(true, id);
          qimaiLoginCache = { at: 0, data: null };
          return send(res, 200, Object.assign({ ok: true, status }, qimaiPool.listAccounts()));
        }
        if (action === 'check') {
          if (!id) return send(res, 400, { error: 'id 必填' });
          const status = await qimaiClient.checkLogin(false, id, { probeData: true });
          qimaiLoginCache = { at: 0, data: null };
          return send(res, 200, Object.assign({
            ok: true,
            status,
            ip_cooldown: qimaiPool.getIpCooldown(),
            settings: qimaiPool.getSettingsPublic(),
          }, qimaiPool.listAccounts()));
        }
        if (action === 'clear-limit') {
          if (!id) return send(res, 400, { error: 'id 必填' });
          const account = qimaiPool.clearLimited(id);
          if (!account) return send(res, 404, { error: '七麦账号不存在：' + id });
          return send(res, 200, Object.assign({ ok: true, account }, qimaiPool.listAccounts()));
        }
        if (action === 'password-login') {
          if (!id) return send(res, 400, { error: 'id 必填' });
          let user = String((b && b.user) || '').trim();
          let pass = String((b && b.pass) || '');
          if ((!user || !pass) && !(b && b.use_saved === false)) {
            const saved = credVault.getCred('qimai', id);
            if (saved) { user = saved.user; pass = saved.pass; }
          }
          if (!user || !pass) return send(res, 400, { error: '七麦账号和密码不能为空（或尚未保存托管账密）' });
          const r = await runQimaiPasswordLoginScript(id, user, pass);
          qimaiLoginCache = { at: 0, data: null };
          if (!r.ok) {
            return send(res, 400, Object.assign({
              ok: false,
              captcha_required: !!r.captcha_required,
              error: r.error || '七麦登录失败',
            }, qimaiPool.listAccounts()));
          }
          if (!b || b.save_cred !== false) {
            credVault.saveCred('qimai', id, user, pass);
          }
          return send(res, 200, Object.assign({ ok: true, status: r.status || null }, qimaiPool.listAccounts()));
        }
        if (action === 'delete-cred') {
          if (!id) return send(res, 400, { error: 'id 必填' });
          credVault.deleteCred('qimai', id);
          return send(res, 200, Object.assign({ ok: true }, qimaiPool.listAccounts()));
        }
        const created = qimaiPool.addAccount({
          label: b && b.label,
          cookie: b && b.cookie,
        });
        let status = null;
        let login_ok = null;
        let login_error = null;
        let captcha_required = false;
        const addUser = String((b && b.user) || '').trim();
        const addPass = String((b && b.pass) || '');
        if (addUser && addPass) {
          const lr = await runQimaiPasswordLoginScript(created.id, addUser, addPass);
          login_ok = !!lr.ok;
          captcha_required = !!lr.captcha_required;
          if (lr.ok) {
            status = lr.status || null;
            if (!b || b.save_cred !== false) credVault.saveCred('qimai', created.id, addUser, addPass);
          } else {
            login_error = lr.error || '七麦登录失败';
          }
        } else if (b && b.cookie && String(b.cookie).trim()) {
          status = await qimaiClient.checkLogin(false, created.id);
        }
        qimaiLoginCache = { at: 0, data: null };
        return send(res, 200, Object.assign({
          ok: true,
          account: created,
          status,
          login_ok,
          login_error,
          captcha_required,
        }, qimaiPool.listAccounts()));
      }
      if (req.method === 'DELETE') {
        const id = String(q.get('id') || '').trim();
        if (!id) return send(res, 400, { error: 'id 必填' });
        const r = qimaiPool.removeAccount(id);
        if (!r.ok) return send(res, 400, r);
        credVault.deleteCred('qimai', id);
        qimaiLoginCache = { at: 0, data: null };
        return send(res, 200, Object.assign({ ok: true }, r, qimaiPool.listAccounts()));
      }
      return send(res, 405, { error: 'method not allowed' });
    }

    case '/api/collect/overview': {
      return send(res, 200, buildCollectOverview());
    }

    case '/api/qimai/task': {
      return send(res, 200, qimaiTask);
    }

    case '/api/qimai/progress': {
      const p = readJSON(QM_PROG_FILE, null) || blankQimaiProgress();
      const ageMs = p.updated_at ? (Date.now() - new Date(p.updated_at).getTime()) : Infinity;
      const fresh = ageMs < 3 * 60 * 1000;
      return send(res, 200, Object.assign(p, {
        fresh,
        running: qimaiTask.running || (fresh && p.phase === 'collect'),
      }));
    }

    case '/api/qimai/collect-resume': {
      return send(res, 200, qimaiResumableInfo());
    }

    case '/api/qimai/collect': {
      if (req.method !== 'POST') return send(res, 405, { error: 'method not allowed' });
      let body = await readBody(req);
      if (!body || typeof body !== 'object') body = {};
      const ipCd = qimaiPool.getIpCooldown();
      if (ipCd.active && !body.force) {
        return send(res, 423, {
          ok: false,
          ip_cooling: true,
          ip_cooldown: ipCd,
          error: `当前出口 IP（${ipCd.banip || ipCd.proxy_key}）正处于七麦风控冷却中（还剩约 ${ipCd.remain_min} 分钟），暂不发起采集以免刷新封禁计时。请等待解封，或在「七麦账号池」配置代理 IP。`,
        });
      }
      const r = startQimaiCollect(body);
      return send(res, r.code || (r.ok ? 200 : 500), r);
    }

    case '/api/qimai/stop': {
      if (req.method !== 'POST') return send(res, 405, { error: 'method not allowed' });
      if (!qimaiChild || !qimaiTask.running) {
        return send(res, 200, { ok: true, stopped: false, message: '当前没有运行中的七麦采集任务' });
      }
      try {
        pushQimaiLog('[qimai] 收到手动暂停指令，正在保存进度并停止…');
        qimaiChild.kill('SIGTERM');
        return send(res, 200, { ok: true, stopped: true, message: '已发送暂停指令' });
      } catch (e) {
        return send(res, 500, { error: e.message });
      }
    }

    default:
      return send(res, 404, { error: 'unknown api: ' + u.pathname });
  }
}

function runQimaiPasswordLoginScript(id, user, pass) {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [path.join(ROOT, 'scripts', '08-qimai-login.js')],
      {
        cwd: ROOT,
        timeout: 45000,
        env: Object.assign({}, process.env, {
          NODE_PATH,
          QM_LOGIN_ACCOUNT: id,
          QM_LOGIN_USER: user,
          QM_LOGIN_PASS: pass,
        }),
      },
      (err, stdout, stderr) => {
        const lines = String(stdout || '').trim().split(/\r?\n/).filter(Boolean);
        let parsed = null;
        for (let i = lines.length - 1; i >= 0; i--) {
          try { parsed = JSON.parse(lines[i]); break; } catch (_) { /* ignore */ }
        }
        if (parsed) return resolve(parsed);
        resolve({ ok: false, error: (err && err.message) || String(stderr || '').trim() || '七麦登录脚本执行失败' });
      }
    );
  });
}

function buildCollectOverview() {
  const p = readJSON(QM_PROG_FILE, null) || blankQimaiProgress();
  const ageMs = p.updated_at ? (Date.now() - new Date(p.updated_at).getTime()) : Infinity;
  const fresh = ageMs < 3 * 60 * 1000;
  const running = !!(qimaiTask.running || (fresh && p.phase === 'collect'));
  const done = Number((p.collect && p.collect.done_devs) || 0);
  const total = Number((p.collect && p.collect.total_devs) || 0);
  const pct = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : (p.phase === 'done' ? 100 : 0);
  const startedMs = p.started_at ? Date.parse(p.started_at) : (qimaiTask.startedAt ? Date.parse(qimaiTask.startedAt) : 0);
  const elapsedSec = startedMs ? Math.max(1, Math.round(((running ? Date.now() : (p.updated_at ? Date.parse(p.updated_at) : Date.now())) - startedMs) / 1000)) : null;
  const etaSec = (running && elapsedSec && done > 0 && total > done) ? Math.round((elapsedSec / done) * (total - done)) : null;

  const pool = qimaiPool.listAccounts();
  const settings = qimaiPool.getSettingsPublic();
  const ipCd = qimaiPool.getIpCooldown();
  const accts = pool.accounts || [];
  const coolingAccts = accts.filter((a) => a.limited);
  const expiredAccts = accts.filter((a) => !a.limited && !a.usable);
  const activeAcct = p.active_account || accts.find((a) => a.active) || null;
  const items = Array.isArray(p.items) ? p.items : [];
  const errCount = items.filter((it) => it.state === 'error' || it.state === 'rate_limited' || it.state === 'ip_blocked').length;
  const recs = [];
  if (ipCd && ipCd.active) {
    recs.push({ level: 'err', title: `出口 IP 冷却中（约剩 ${ipCd.remain_min} 分钟）`, desc: '等待自然解封或切换住宅/独立代理 IP，期间不要强行高频请求。' });
  }
  if (coolingAccts.length) {
    recs.push({ level: 'warn', title: `${coolingAccts.length} 个七麦账号处于冷却状态`, desc: coolingAccts.map((a) => `${a.label}(${a.id}): ${a.last_reason || '限流冷却'}`).join('；') });
  }
  if (expiredAccts.length) {
    const savedN = expiredAccts.filter((a) => a.has_saved_creds).length;
    recs.push({ level: 'warn', title: `${expiredAccts.length} 个七麦账号登录态失效`, desc: savedN > 0 ? `其中 ${savedN} 个已托管加密凭据，采集与 6 小时保活会自动重登；也可点「一键重登」。` : '建议在七麦账号池执行密码登录并勾选保存加密凭据。' });
  }
  recs.push({ level: 'ok', title: '风控与限流规避策略已生效', desc: `10001(未收录)不再误判限流；请求基础间隔 ${settings.min_gap_ms}ms + 随机抖动 + 慢响应退避；按 ${settings.slice_size} 家轮转分批，定时任务每日 03:15 / 10:30 / 16:30 自动推进。` });

  return {
    ok: true,
    source: 'qimai',
    running,
    phase: running ? (p.phase === 'idle' ? 'collect' : p.phase) : (p.phase || 'idle'),
    phase_label: p.phase_label || (running ? '正在采集七麦数据…' : '当前空闲'),
    step: p.step || (p.phase === 'done' ? 'done' : (running ? 'collect' : 'idle')),
    mode: p.mode || qimaiTask.mode || null,
    pct,
    done,
    total,
    records_done: Number((p.collect && p.collect.records_done) || 0),
    started_at: p.started_at || qimaiTask.startedAt || null,
    updated_at: p.updated_at || null,
    finished_at: qimaiTask.finishedAt || null,
    elapsed_sec: elapsedSec,
    eta_sec: etaSec,
    current_dev: p.current_dev || '',
    current_bundle: p.current_bundle || '',
    active_account: activeAcct,
    egress: {
      label: p.egress || (settings.has_proxy ? settings.proxy_masked : '服务器直连'),
      has_proxy: !!settings.has_proxy,
      ip_cooldown: ipCd,
    },
    pacing: Object.assign({ min_gap_ms: settings.min_gap_ms, slice_size: settings.slice_size }, p.pacing || {}),
    stats: Object.assign({
      developers_done: done,
      apps_collected: Number((p.collect && p.collect.records_done) || 0),
      errors: errCount,
    }, p.stats || {}),
    last_error: p.last_error || '',
    accounts_summary: {
      usable: pool.usable,
      total: pool.total,
      cooling: coolingAccts.length,
      expired: expiredAccts.length,
      saved_creds: accts.filter((a) => a.has_saved_creds).length,
    },
    developers: items.slice(0, 300),
    log: (qimaiTask.log || []).slice(-100),
    recommendations: recs,
  };
}

let qimaiKeepAliveTimer = null;
function startQimaiKeepAlive() {
  if (qimaiKeepAliveTimer || process.env.CM_AUTO_CATCHUP === '0') return;
  const runProbe = async () => {
    try {
      if (qimaiTask.running) return;
      const cd = qimaiPool.getIpCooldown();
      if (cd && cd.active) return;
      const list = (qimaiPool.listAccounts().accounts || []);
      for (const a of list) {
        if (a.limited) continue;
        if (!a.has_cookie && !a.has_saved_creds) continue;
        let loggedIn = false;
        if (a.has_cookie) {
          const st = await qimaiClient.checkLogin(false, a.id);
          loggedIn = !!(st && st.logged_in);
        }
        if (!loggedIn && a.has_saved_creds) {
          const cred = credVault.getCred('qimai', a.id);
          if (cred && cred.user && cred.pass) {
            console.log(`[qimai-keepalive] 账号 ${a.id} 登录态失效，自动用托管凭据刷新…`);
            const r = await runQimaiPasswordLoginScript(a.id, cred.user, cred.pass);
            console.log(`[qimai-keepalive] 账号 ${a.id} 自动刷新${r.ok ? '成功' : '失败: ' + (r.error || 'unknown')}`);
            qimaiLoginCache = { at: 0, data: null };
          }
        }
      }
    } catch (e) {
      console.error('[qimai-keepalive] ' + e.message);
    }
  };
  qimaiKeepAliveTimer = setInterval(runProbe, 6 * 3600 * 1000);
  if (qimaiKeepAliveTimer.unref) qimaiKeepAliveTimer.unref();
}

// ---------------------------------------------------------------- 启动
const server = http.createServer((req, res) => {
  let u, pathname;
  try {
    u = new URL(req.url, `http://${req.headers.host || HOST}`);
    pathname = decodeURIComponent(u.pathname);
  } catch (e) {
    return sendText(res, 400, 'invalid URL');
  }
  if (u.pathname.startsWith('/api/')) {
    Promise.resolve(api(req, res, u)).catch((e) => {
      console.error('[api] ' + u.pathname + ' ' + (e && e.stack ? e.stack : e));
      send(res, 500, { error: String((e && e.message) || e) });
    });
  } else {
    serveStatic(res, pathname);
  }
});

server.listen(PORT, HOST, () => {
  const latest = listDates().slice(-1)[0];
  if (latest) snapshotViewsQimai.get(latest, 'overview').then((entry) => {
    if (entry) entry.encoded.set('gzip', compressCached(entry.body, 'gzip'));
  }).catch((e) => console.log('[snapshot] 预热失败: ' + e.message));
  console.log('');
  console.log('  七麦竞品监控平台已启动');
  console.log('  →  本机：http://127.0.0.1:' + PORT);
  if (PUBLIC_URL) {
    console.log('  →  对外：' + PUBLIC_URL);
    console.log('      访问口令：' + (ACCESS_TOKEN ? '已启用' : '[!] 未设置'));
  }
  if (LAN_MODE && !PUBLIC_URL) {
    const addrs = lanAddresses();
    if (addrs.length) {
      console.log('');
      console.log('  局域网共享已开启（只读访问）：');
      addrs.forEach((a) => console.log('      http://' + a.address + ':' + PORT + '    [' + a.name + ']'));
    }
  }
  console.log('');
  startQimaiKeepAlive();
  if (process.env.CM_NO_OPEN !== '1') {
    const url = 'http://127.0.0.1:' + PORT;
    try {
      if (EDGE_EXE) execFile(EDGE_EXE, [url], () => { /* ignore */ });
      else if (process.platform === 'win32') exec('start "" "' + url + '"');
      else if (process.platform === 'darwin') exec('open "' + url + '"');
      else exec('xdg-open "' + url + '"');
    } catch (e) { /* ignore */ }
  }
  if (!fs.existsSync(NODE_PATH)) {
    console.log('  [!] 未找到依赖目录：' + NODE_PATH);
  }
});

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') {
    console.error(`\n  端口 ${PORT} 已被占用。\n`);
  } else {
    console.error('\n  启动失败：' + e.message + '\n');
  }
  process.exit(1);
});

/**
 * lib/qimai-account-pool.js —— 七麦数据账号池（runtime/qimai-accounts.json）
 *
 * 支持多个七麦账号（Cookie 隔离）、切换当前主账号、检测登录态、
 * 限流冷却标记与自动切换下一个可用账号。
 */
const fs = require('fs');
const path = require('path');
const credVault = require('./cred-vault');

const ROOT = path.resolve(__dirname, '..');
const POOL_FILE = path.join(ROOT, 'runtime', 'qimai-accounts.json');
const SETTINGS_FILE = path.join(ROOT, 'runtime', 'qimai-settings.json');
const IP_COOLDOWN_FILE = path.join(ROOT, 'runtime', 'qimai-ip-cooldown.json');
const LEGACY_LOCAL_COOKIE_FILE = path.join(ROOT, 'runtime', 'qimai-cookie.json');
const ASA_CONFIG_FILE = process.env.QM_COOKIE_FILE || './runtime/qimai-config.json';

const DEFAULT_SETTINGS = {
  min_gap_ms: 1800,
  slice_size: 15,
  proxy_url: '',
};

function readJsonSafe(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    return null;
  }
}

function writeJsonAtomic(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

function seedCookie() {
  const local = readJsonSafe(LEGACY_LOCAL_COOKIE_FILE);
  if (local && typeof local.cookie === 'string' && local.cookie.trim()) {
    return local.cookie.trim();
  }
  const asa = readJsonSafe(ASA_CONFIG_FILE);
  if (asa && typeof asa.cookie === 'string' && asa.cookie.trim()) {
    return asa.cookie.trim();
  }
  return '';
}

function nowISO(t) {
  return new Date(t === undefined ? Date.now() : t).toISOString();
}

function readStore() {
  let s = readJsonSafe(POOL_FILE);
  if (!s || !Array.isArray(s.accounts) || !s.accounts.length) {
    const ck = seedCookie();
    const ts = nowISO();
    s = {
      active_id: 'q1',
      accounts: [{
        id: 'q1',
        label: '默认七麦账号',
        cookie: ck,
        username: '',
        realname: '',
        isVip: false,
        login: { state: 'unknown', checked_at: null, reason: '' },
        limited_until: null,
        last_reason: '',
        created_at: ts,
        updated_at: ts,
      }],
      updated_at: ts,
    };
    try { writeJsonAtomic(POOL_FILE, s); } catch (e) { /* ignore */ }
    return s;
  }
  for (const a of s.accounts) {
    a.cookie = typeof a.cookie === 'string' ? a.cookie : '';
    a.login = a.login || { state: 'unknown', checked_at: null, reason: '' };
  }
  if (!s.active_id || !s.accounts.some((a) => a.id === s.active_id)) {
    s.active_id = s.accounts[0].id;
  }
  return s;
}

function writeStore(s) {
  s.updated_at = nowISO();
  writeJsonAtomic(POOL_FILE, s);
  return s;
}

function isLimited(a, t = Date.now()) {
  return !!(a && a.limited_until && Date.parse(a.limited_until) > t);
}

function statusOf(a, t = Date.now()) {
  if (!a) return 'unknown';
  if (isLimited(a, t)) return 'limited';
  if (!String(a.cookie || '').trim()) return 'empty';
  const ls = (a.login && a.login.state) || 'unknown';
  if (ls === 'expired') return 'expired';
  if (ls === 'ok') return 'ok';
  return 'unknown';
}

function usableAccount(a, t = Date.now()) {
  if (!a || !String(a.cookie || '').trim()) return false;
  const st = statusOf(a, t);
  return st !== 'limited' && st !== 'expired';
}

function accountView(a, activeId, t = Date.now()) {
  const ck = String((a && a.cookie) || '').trim();
  const cred = credVault.hasCred('qimai', a.id);
  return {
    id: a.id,
    label: a.label || a.id,
    active: a.id === activeId,
    has_cookie: !!ck,
    cookie_len: ck.length,
    username: a.username || '',
    realname: a.realname || '',
    isVip: !!a.isVip,
    has_saved_creds: cred.saved,
    saved_user_masked: cred.user_masked,
    login: a.login || { state: 'unknown', checked_at: null, reason: '' },
    limited: isLimited(a, t),
    limited_until: a.limited_until || null,
    last_reason: a.last_reason || '',
    status: statusOf(a, t),
    usable: usableAccount(a, t),
    created_at: a.created_at || null,
    updated_at: a.updated_at || null,
  };
}

function listAccounts(t = Date.now()) {
  const s = readStore();
  const views = s.accounts.map((a) => accountView(a, s.active_id, t));
  return {
    active_id: s.active_id,
    total: views.length,
    usable: views.filter((v) => v.usable).length,
    accounts: views,
  };
}

function getAccount(id) {
  const s = readStore();
  const targetId = String(id || '').trim() || s.active_id;
  return s.accounts.find((a) => a.id === targetId) || s.accounts[0] || null;
}

function addAccount({ label, cookie } = {}) {
  const s = readStore();
  let n = 1;
  while (s.accounts.some((a) => a.id === 'q' + n)) n++;
  const id = 'q' + n;
  const ts = nowISO();
  const acc = {
    id,
    label: String(label || '').trim() || ('七麦账号 ' + n),
    cookie: String(cookie || '').trim(),
    username: '',
    realname: '',
    isVip: false,
    login: { state: 'unknown', checked_at: null, reason: '' },
    limited_until: null,
    last_reason: '',
    created_at: ts,
    updated_at: ts,
  };
  s.accounts.push(acc);
  writeStore(s);
  return accountView(acc, s.active_id);
}

function updateAccount(id, patch = {}) {
  const s = readStore();
  const a = s.accounts.find((x) => x.id === id);
  if (!a) return { ok: false, error: '七麦账号不存在：' + id };
  if (patch.label !== undefined) {
    const lbl = String(patch.label || '').trim();
    if (lbl) a.label = lbl;
  }
  if (patch.cookie !== undefined) {
    const ck = String(patch.cookie || '').trim();
    a.cookie = ck;
    a.limited_until = null;
    a.last_reason = '';
    a.login = { state: 'unknown', checked_at: null, reason: '' };
    if (!ck) {
      a.username = '';
      a.realname = '';
      a.isVip = false;
    }
  }
  a.updated_at = nowISO();
  writeStore(s);
  return { ok: true, account: accountView(a, s.active_id) };
}

function setActiveAccount(id) {
  const s = readStore();
  const a = s.accounts.find((x) => x.id === id);
  if (!a) return { ok: false, error: '七麦账号不存在：' + id };
  s.active_id = a.id;
  writeStore(s);
  return { ok: true, active_id: s.active_id, account: accountView(a, s.active_id) };
}

function removeAccount(id) {
  const s = readStore();
  if (s.accounts.length <= 1) {
    return { ok: false, error: '至少保留 1 个七麦账号' };
  }
  const idx = s.accounts.findIndex((x) => x.id === id);
  if (idx < 0) return { ok: false, error: '七麦账号不存在：' + id };
  s.accounts.splice(idx, 1);
  if (s.active_id === id) {
    s.active_id = s.accounts[0].id;
  }
  writeStore(s);
  credVault.deleteCred('qimai', id);
  return { ok: true, removed: id, active_id: s.active_id };
}

function setLoginResult(id, res) {
  const s = readStore();
  const a = s.accounts.find((x) => x.id === id);
  if (!a) return null;
  if (res.logged_in) {
    a.username = res.username || a.username || '';
    a.realname = res.realname || a.realname || '';
    a.isVip = !!res.isVip;
    a.login = {
      state: 'ok',
      checked_at: res.checked_at || nowISO(),
      reason: res.reason || '登录态有效',
    };
  } else {
    a.login = {
      state: 'expired',
      checked_at: res.checked_at || nowISO(),
      reason: res.reason || '登录态失效',
    };
  }
  a.updated_at = nowISO();
  writeStore(s);
  return accountView(a, s.active_id);
}

function markLimited(id, reason, minutes = 60) {
  const s = readStore();
  const a = s.accounts.find((x) => x.id === id);
  if (!a) return null;
  a.limited_until = nowISO(Date.now() + Math.max(1, Number(minutes) || 60) * 60000);
  a.last_reason = String(reason || '').slice(0, 200);
  a.updated_at = nowISO();
  writeStore(s);
  return accountView(a, s.active_id);
}

function clearLimited(id) {
  const s = readStore();
  const a = s.accounts.find((x) => x.id === id);
  if (!a) return null;
  a.limited_until = null;
  a.last_reason = '';
  a.updated_at = nowISO();
  writeStore(s);
  return accountView(a, s.active_id);
}

function pickNextUsable(excludeIds = [], t = Date.now()) {
  const s = readStore();
  const excl = new Set(excludeIds || []);
  const ordered = [
    ...s.accounts.filter((a) => a.id === s.active_id),
    ...s.accounts.filter((a) => a.id !== s.active_id),
  ];
  return ordered.find((a) => !excl.has(a.id) && usableAccount(a, t)) || null;
}

// ---------------------------------------------------------------- 七麦节奏、代理配置 & IP 冷却
function intInRange(v, lo, hi) {
  const n = Number(v);
  return Number.isInteger(n) && n >= lo && n <= hi ? n : null;
}

function maskProxyUrl(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  try {
    const u = new URL(s);
    if (u.password) u.password = '***';
    return u.toString().replace(/\/$/, '');
  } catch (e) {
    return s;
  }
}

function getSettings() {
  const stored = readJsonSafe(SETTINGS_FILE) || {};
  const envGap = intInRange(process.env.QM_MIN_GAP_MS, 300, 10000);
  const envSlice = intInRange(process.env.QM_SLICE_SIZE, 1, 200);
  const envProxy = typeof process.env.QM_PROXY_URL === 'string' && process.env.QM_PROXY_URL.trim()
    ? process.env.QM_PROXY_URL.trim()
    : '';
  const min_gap_ms = envGap != null
    ? envGap
    : (intInRange(stored.min_gap_ms, 300, 10000) ?? DEFAULT_SETTINGS.min_gap_ms);
  const slice_size = envSlice != null
    ? envSlice
    : (intInRange(stored.slice_size, 1, 200) ?? DEFAULT_SETTINGS.slice_size);
  const proxy_url = envProxy || String(stored.proxy_url || '').trim();
  return {
    min_gap_ms,
    slice_size,
    proxy_url,
    updated_at: stored.updated_at || null,
  };
}

function getSettingsPublic() {
  const s = getSettings();
  return {
    min_gap_ms: s.min_gap_ms,
    slice_size: s.slice_size,
    has_proxy: !!s.proxy_url,
    proxy_masked: maskProxyUrl(s.proxy_url),
    updated_at: s.updated_at,
  };
}

function currentProxyKey() {
  const p = getSettings().proxy_url;
  if (!p) return 'direct';
  try {
    const u = new URL(p);
    return `${u.protocol}//${u.host}`;
  } catch (e) {
    return p;
  }
}

function clearIpCooldown() {
  try {
    if (fs.existsSync(IP_COOLDOWN_FILE)) fs.unlinkSync(IP_COOLDOWN_FILE);
  } catch (e) { /* ignore */ }
  return getIpCooldown();
}

function getIpCooldown(t = Date.now()) {
  const c = readJsonSafe(IP_COOLDOWN_FILE);
  const curKey = currentProxyKey();
  if (!c || !c.until || c.proxy_key !== curKey) {
    return {
      active: false,
      banip: '',
      code: null,
      reason: '',
      banned_at: null,
      until: null,
      remain_min: 0,
      proxy_key: curKey,
    };
  }
  const remainMs = Date.parse(c.until) - t;
  if (!Number.isFinite(remainMs) || remainMs <= 0) {
    return {
      active: false,
      banip: c.banip || '',
      code: c.code || null,
      reason: c.reason || '',
      banned_at: c.banned_at || null,
      until: c.until,
      remain_min: 0,
      proxy_key: curKey,
    };
  }
  return {
    active: true,
    banip: c.banip || '',
    code: c.code || 10605,
    reason: c.reason || '当前网络或账号异常，请半小时后重试',
    banned_at: c.banned_at || null,
    until: c.until,
    remain_min: Math.max(1, Math.ceil(remainMs / 60000)),
    proxy_key: curKey,
  };
}

function recordIpCooldown({ banip = '', code = 10605, reason = '', minutes = 35 } = {}) {
  const nowMs = Date.now();
  const durMin = Math.max(1, Number(minutes) || 35);
  const rec = {
    banip: String(banip || ''),
    code: Number(code) || 10605,
    reason: String(reason || '当前网络或账号异常，请半小时后重试').slice(0, 200),
    banned_at: nowISO(nowMs),
    until: nowISO(nowMs + durMin * 60000),
    proxy_key: currentProxyKey(),
  };
  writeJsonAtomic(IP_COOLDOWN_FILE, rec);
  return getIpCooldown(nowMs);
}

function saveSettings(patch = {}) {
  const cur = readJsonSafe(SETTINGS_FILE) || {};
  const next = {
    min_gap_ms: intInRange(cur.min_gap_ms, 300, 10000) ?? DEFAULT_SETTINGS.min_gap_ms,
    slice_size: intInRange(cur.slice_size, 1, 200) ?? DEFAULT_SETTINGS.slice_size,
    proxy_url: String(cur.proxy_url || '').trim(),
  };

  if (patch.min_gap_ms !== undefined && patch.min_gap_ms !== '') {
    const v = intInRange(patch.min_gap_ms, 300, 10000);
    if (v == null) return { ok: false, error: '请求间隔必须是 300..10000 的整数 (ms)' };
    next.min_gap_ms = v;
  }
  if (patch.slice_size !== undefined && patch.slice_size !== '') {
    const v = intInRange(patch.slice_size, 1, 200);
    if (v == null) return { ok: false, error: '每批轮转家数必须是 1..200 的整数' };
    next.slice_size = v;
  }
  const prevProxy = next.proxy_url;
  if (patch.proxy_url !== undefined) {
    const raw = String(patch.proxy_url || '').trim();
    if (!raw) {
      next.proxy_url = '';
    } else if (raw.includes('***') && prevProxy && raw === maskProxyUrl(prevProxy)) {
      // 界面未改密码掩码，保留原代理
      next.proxy_url = prevProxy;
    } else {
      let u;
      try {
        u = new URL(raw);
      } catch (e) {
        return { ok: false, error: '代理地址格式无效，请使用 http://host:port 或 http://user:pass@host:port' };
      }
      if (!['http:', 'https:'].includes(u.protocol) || !u.hostname) {
        return { ok: false, error: '代理协议仅支持 http:// 或 https://' };
      }
      next.proxy_url = raw;
    }
  }

  next.updated_at = nowISO();
  writeJsonAtomic(SETTINGS_FILE, next);
  if (next.proxy_url !== prevProxy) {
    clearIpCooldown();
  }
  return { ok: true, settings: getSettingsPublic(), ip_cooldown: getIpCooldown() };
}

module.exports = {
  POOL_FILE,
  SETTINGS_FILE,
  IP_COOLDOWN_FILE,
  DEFAULT_SETTINGS,
  readStore,
  writeStore,
  statusOf,
  usableAccount,
  accountView,
  listAccounts,
  getAccount,
  addAccount,
  updateAccount,
  setActiveAccount,
  removeAccount,
  setLoginResult,
  markLimited,
  clearLimited,
  pickNextUsable,
  maskProxyUrl,
  getSettings,
  getSettingsPublic,
  saveSettings,
  getIpCooldown,
  recordIpCooldown,
  clearIpCooldown,
};

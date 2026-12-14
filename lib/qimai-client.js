/**
 * lib/qimai-client.js —— 七麦数据 API 客户端（零外部依赖）
 *
 * 账号来源：lib/qimai-account-pool.js（runtime/qimai-accounts.json）
 *   - 支持多七麦账号切换（Cookie 隔离）
 *   - 缺失/失效时可通过共享浏览器 CDP（http://127.0.0.1:19218）同步当前页面 Cookie 到指定账号槽位
 *
 * 限速策略：单并发串行排队 + 默认 450ms~600ms 间隔；命中 429/风控码抛出 rateLimited 错误，
 * 由上层采集脚本标记当前账号冷却并切换下一可用账号。
 */
const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const qimaiPool = require('./qimai-account-pool');

const ROOT = path.resolve(__dirname, '..');
const LOCAL_COOKIE_FILE = path.join(ROOT, 'runtime', 'qimai-cookie.json');
const ASA_CONFIG_FILE = process.env.QM_COOKIE_FILE || './runtime/qimai-config.json';
const CDP_URL = (process.env.QM_CDP_URL || 'http://127.0.0.1:19218').replace(/\/+$/, '');
const DEFAULT_MIN_GAP_MS = 1800;

// 七麦安卓渠道 ID -> 竞品监控平台规范渠道 ID（见 lib/markets.js）
// 注：七麦不含荣耀渠道
const QM_TO_CM_MARKET = {
  9: 5, // OPPO
  8: 4, // vivo
  6: 2, // 华为
  4: 3, // 小米
};
const CM_TO_QM_MARKET = {
  5: 9,
  4: 8,
  2: 6,
  3: 4,
};
const QM_MARKET_NAME = {
  9: 'OPPO',
  8: 'vivo',
  6: '华为',
  4: '小米',
};

const RATE_LIMIT_CODES = new Set([429, 10601, 10605]);

class QimaiError extends Error {
  constructor(message, code, opts = {}) {
    super(message);
    this.name = 'QimaiError';
    this.code = code;
    this.rateLimited = !!opts.rateLimited;
    this.ipBanned = !!opts.ipBanned;
    this.loggedOut = !!opts.loggedOut;
    this.notFound = !!opts.notFound;
  }
}

function analysis(apiPath, params = {}, now = Date.now()) {
  const key = 'xyz517cda96efgh';
  const values = Object.entries(params)
    .filter(([k]) => k !== 'analysis')
    .map(([, v]) => String(v))
    .sort()
    .join('');
  const value = `${Buffer.from(values).toString('base64')}@#${apiPath}@#${now - 1661224081041}@#3`;
  const encoded = [...value]
    .map((c, i) => String.fromCharCode(c.charCodeAt(0) ^ key.charCodeAt((i + 10) % key.length)))
    .join('');
  return Buffer.from(encoded).toString('base64');
}

function readJsonSafe(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    return null;
  }
}

function writeCookieCache(cookie, meta = {}) {
  try {
    fs.mkdirSync(path.dirname(LOCAL_COOKIE_FILE), { recursive: true });
    const tmp = LOCAL_COOKIE_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({
      cookie,
      updated_at: new Date().toISOString(),
      ...meta,
    }, null, 2), 'utf8');
    fs.renameSync(tmp, LOCAL_COOKIE_FILE);
  } catch (e) { /* ignore */ }
}

function readCookie(accountId) {
  const acct = qimaiPool.getAccount(accountId);
  if (acct && typeof acct.cookie === 'string' && acct.cookie.trim()) {
    return acct.cookie.trim();
  }
  if (!accountId) {
    const local = readJsonSafe(LOCAL_COOKIE_FILE);
    if (local && typeof local.cookie === 'string' && local.cookie.trim()) {
      return local.cookie.trim();
    }
    const asa = readJsonSafe(ASA_CONFIG_FILE);
    if (asa && typeof asa.cookie === 'string' && asa.cookie.trim()) {
      return asa.cookie.trim();
    }
  }
  return '';
}

async function syncCookieFromCDP(accountId) {
  const targets = await fetch(`${CDP_URL}/json/list`, { signal: AbortSignal.timeout(3000) })
    .then((r) => r.json())
    .catch(() => { throw new Error('无法连接共享登录浏览器（' + CDP_URL + '）'); });

  const target = (Array.isArray(targets) ? targets : [])
    .find((t) => t && t.type === 'page' && /^https:\/\/www\.qimai\.cn\//.test(t.url || ''));
  if (!target || !target.webSocketDebuggerUrl) {
    throw new Error('共享浏览器中未找到已打开的七麦页面');
  }

  const cookies = await new Promise((resolve, reject) => {
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    const timer = setTimeout(() => {
      try { ws.close(); } catch (e) { /* ignore */ }
      reject(new Error('读取七麦浏览器 Cookie 超时'));
    }, 5000);

    ws.addEventListener('open', () => {
      ws.send(JSON.stringify({
        id: 1,
        method: 'Network.getCookies',
        params: { urls: ['https://api.qimai.cn/', 'https://www.qimai.cn/'] },
      }));
    });
    ws.addEventListener('error', () => {
      clearTimeout(timer);
      reject(new Error('连接七麦浏览器 WebSocket 失败'));
    });
    ws.addEventListener('message', (event) => {
      try {
        const msg = JSON.parse(event.data);
        if (msg.id !== 1) return;
        clearTimeout(timer);
        try { ws.close(); } catch (e) { /* ignore */ }
        const list = msg.result && msg.result.cookies;
        if (!Array.isArray(list)) return reject(new Error('未能获取七麦 Cookie 列表'));
        resolve(list);
      } catch (e) {
        clearTimeout(timer);
        reject(e);
      }
    });
  });

  const cookie = cookies
    .filter((c) => ['qimai.cn', '.qimai.cn', 'api.qimai.cn'].includes(c.domain))
    .map((c) => `${c.name}=${c.value}`)
    .join('; ');

  if (!cookie) throw new Error('共享浏览器中未找到七麦登录 Cookie');

  const store = qimaiPool.readStore();
  const targetId = String(accountId || store.active_id || 'q1').trim();
  qimaiPool.updateAccount(targetId, { cookie });
  if (targetId === store.active_id) {
    writeCookieCache(cookie, { source: 'cdp', account_id: targetId });
  }
  return cookie;
}

// 礼貌串行队列
let queueTail = Promise.resolve();
let nextAllowedAt = 0;

function sleep(ms) {
  return ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve();
}

function fetchViaProxy(targetUrl, headers, proxyUrlStr, timeoutMs = 25000) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let connectReq = null;
    let targetReq = null;
    let tunnelSocket = null;
    const finishErr = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { if (connectReq) connectReq.destroy(); } catch (_) { /* ignore */ }
      try { if (targetReq) targetReq.destroy(); } catch (_) { /* ignore */ }
      try { if (tunnelSocket) tunnelSocket.destroy(); } catch (_) { /* ignore */ }
      reject(err);
    };

    let target, proxy;
    try {
      target = targetUrl instanceof URL ? targetUrl : new URL(String(targetUrl));
      proxy = new URL(String(proxyUrlStr));
    } catch (e) {
      return reject(new Error('无效的 URL 或代理地址'));
    }

    const timer = setTimeout(() => finishErr(new Error('七麦代理请求超时')), timeoutMs);
    const targetPort = Number(target.port || (target.protocol === 'https:' ? 443 : 80));
    const connectHeaders = { Host: `${target.hostname}:${targetPort}` };
    if (proxy.username || proxy.password) {
      const auth = Buffer.from(
        `${decodeURIComponent(proxy.username || '')}:${decodeURIComponent(proxy.password || '')}`
      ).toString('base64');
      connectHeaders['Proxy-Authorization'] = `Basic ${auth}`;
    }

    const proxyTransport = proxy.protocol === 'https:' ? https : http;
    connectReq = proxyTransport.request({
      host: proxy.hostname,
      port: Number(proxy.port || (proxy.protocol === 'https:' ? 443 : 80)),
      method: 'CONNECT',
      path: `${target.hostname}:${targetPort}`,
      headers: connectHeaders,
    });

    connectReq.on('error', (e) => finishErr(new Error('连接七麦代理失败：' + e.message)));
    connectReq.on('connect', (res, socket) => {
      tunnelSocket = socket;
      socket.on('error', (e) => finishErr(new Error('七麦代理隧道异常：' + e.message)));
      if (res.statusCode !== 200) {
        return finishErr(new Error(`七麦代理 CONNECT 失败：HTTP ${res.statusCode}`));
      }
      const reqMod = target.protocol === 'https:' ? https : http;
      targetReq = reqMod.request({
        hostname: target.hostname,
        port: targetPort,
        path: `${target.pathname}${target.search}`,
        method: 'GET',
        headers,
        socket,
        agent: false,
        ...(target.protocol === 'https:' ? { servername: target.hostname } : {}),
      }, (resp) => {
        const chunks = [];
        resp.on('data', (c) => chunks.push(c));
        resp.on('end', () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          const text = Buffer.concat(chunks).toString('utf8');
          const status = Number(resp.statusCode || 0);
          resolve({
            status,
            ok: status >= 200 && status < 300,
            async json() { return JSON.parse(text); },
          });
        });
        resp.on('error', (e) => finishErr(e));
      });
      targetReq.on('error', (e) => finishErr(e));
      targetReq.end();
    });
    connectReq.end();
  });
}

async function rawFetch(apiPath, params, cookie, proxyUrl = '') {
  const url = new URL(apiPath, 'https://api.qimai.cn');
  for (const [k, v] of Object.entries(params || {})) {
    if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
  }
  url.searchParams.set('analysis', analysis(apiPath, params || {}));

  const headers = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
    Referer: 'https://www.qimai.cn/',
    ...(cookie ? { Cookie: cookie } : {}),
  };
  const effectiveProxy = proxyUrl || qimaiPool.getSettings().proxy_url;
  const t0 = Date.now();
  const res = effectiveProxy
    ? await fetchViaProxy(url, headers, effectiveProxy, 25000)
    : await fetch(url, { headers, signal: AbortSignal.timeout(25000) });
  const elapsedMs = Date.now() - t0;

  if (res.status === 429) {
    throw new QimaiError('七麦接口触发 429 限流', 429, { rateLimited: true });
  }
  if (!res.ok) {
    throw new QimaiError(`七麦 HTTP ${res.status}`, res.status);
  }
  const data = await res.json();
  const code = Number(data && data.code);
  const msg = String((data && data.msg) || '');
  const isIpBan = code === 10605 || !!(data && data.banip) || /当前网络或账号异常|半小时后重试/i.test(msg);
  const isNotFound = code === 10001 || /未获取到相关|未找到|暂无数据|不存在/i.test(msg);
  const isLoggedOut = code === 10002 || code === 10003 || Number(data && data.is_logout) === 1;
  const isRateLimit = isIpBan || RATE_LIMIT_CODES.has(code) || /过于频繁|限流|访问频繁/i.test(msg);
  if (isIpBan) {
    qimaiPool.recordIpCooldown({
      banip: (data && data.banip) || '',
      code,
      reason: msg || '当前网络或账号异常，请半小时后重试',
      minutes: 35,
    });
  }
  if (isRateLimit) {
    throw new QimaiError(
      `七麦风控/限流 ${code}：${msg || '当前网络或账号异常'}`,
      code,
      { rateLimited: true, ipBanned: isIpBan }
    );
  }
  if (isNotFound) {
    throw new QimaiError(`七麦无数据 ${code}：${msg || '未获取到相关数据'}`, code, { notFound: true });
  }
  if (isLoggedOut) {
    throw new QimaiError(`七麦未登录 ${code}：${msg || '登录态失效'}`, code, { loggedOut: true });
  }
  if (code !== 10000) {
    throw new QimaiError(`七麦接口 ${code}：${msg || '请求未成功'}`, code);
  }
  if (elapsedMs > 3000) {
    nextAllowedAt = Math.max(nextAllowedAt, Date.now() + 800);
  }
  return data;
}

function qimaiRequest(apiPath, params = {}, opts = {}) {
  const settingsGap = qimaiPool.getSettings().min_gap_ms || DEFAULT_MIN_GAP_MS;
  const gap = opts.gapMs != null ? Number(opts.gapMs) : settingsGap;
  const run = async () => {
    const now = Date.now();
    const wait = nextAllowedAt - now;
    if (wait > 0) await sleep(wait);
    const jitter = gap >= 500 ? Math.floor(Math.random() * 500) : Math.floor(Math.random() * 120);
    nextAllowedAt = Date.now() + gap + jitter;

    let cookie = opts.cookie !== undefined ? opts.cookie : readCookie(opts.accountId);
    try {
      return await rawFetch(apiPath, params, cookie, opts.proxyUrl || '');
    } catch (e) {
      if (!opts.noSync && (e.code === 10002 || e.code === 10003)) {
        try {
          cookie = await syncCookieFromCDP(opts.accountId);
          return await rawFetch(apiPath, params, cookie, opts.proxyUrl || '');
        } catch (_) { /* throw original error */ }
      }
      throw e;
    }
  };
  const p = queueTail.then(run, run);
  queueTail = p.catch(() => {});
  return p;
}

async function checkLogin(forceSync = false, accountId = null, opts = {}) {
  const checkedAt = new Date().toISOString();
  const store = qimaiPool.readStore();
  const acct = qimaiPool.getAccount(accountId || store.active_id);
  const targetId = acct ? acct.id : (accountId || 'q1');

  let cookie = '';
  if (forceSync) {
    try {
      cookie = await syncCookieFromCDP(targetId);
    } catch (syncErr) {
      return {
        logged_in: false,
        account_id: targetId,
        label: acct ? acct.label : targetId,
        reason: syncErr.message || '同步共享浏览器 Cookie 失败',
        ip_cooldown: qimaiPool.getIpCooldown(),
        checked_at: checkedAt,
      };
    }
  } else {
    cookie = readCookie(targetId);
  }

  if (!cookie) {
    const res = {
      logged_in: false,
      account_id: targetId,
      label: acct ? acct.label : targetId,
      reason: '该账号尚未配置 Cookie',
      ip_cooldown: qimaiPool.getIpCooldown(),
      checked_at: checkedAt,
    };
    qimaiPool.setLoginResult(targetId, res);
    return res;
  }

  const probe = async (ck) => {
    let data;
    try {
      data = await qimaiRequest('/account/userinfo', {}, { cookie: ck, noSync: true, gapMs: 100 });
    } catch (err) {
      if (err && err.loggedOut) {
        return { logged_in: false, reason: '七麦未登录或会话已过期' };
      }
      throw err;
    }
    const u = data && data.userinfo;
    if (!data || Number(data.is_logout) === 1 || !u || !u.username) {
      return { logged_in: false, reason: '七麦未登录或会话已过期', data };
    }
    return {
      logged_in: true,
      username: u.username,
      realname: u.realname || u.username,
      isVip: !!(u.isVip || u.isSvip || u.isEvip),
      reason: '登录态有效',
      data,
    };
  };

  try {
    let r = await probe(cookie);
    if (!r.logged_in && !forceSync && targetId === store.active_id) {
      try {
        cookie = await syncCookieFromCDP(targetId);
        r = await probe(cookie);
      } catch (_) { /* keep expired probe result */ }
    }
    let ipCd = qimaiPool.getIpCooldown();
    let dataOk = !ipCd.active;
    let finalReason = r.reason;
    if (r.logged_in && opts.probeData) {
      if (ipCd.active) {
        dataOk = false;
        finalReason = `账号已登录，但当前出口 IP 处于七麦风控冷却中（剩约 ${ipCd.remain_min} 分钟）`;
      } else {
        try {
          await qimaiRequest('/andapp/info', { appid: '41987' }, { cookie, noSync: true, gapMs: 100 });
          dataOk = true;
        } catch (probeErr) {
          ipCd = qimaiPool.getIpCooldown();
          if (probeErr && probeErr.ipBanned) {
            dataOk = false;
            finalReason = `账号已登录，但业务接口被七麦风控拦截（${probeErr.code}：${ipCd.banip || '当前IP'}，请约半小时后重试或配置代理）`;
          }
        }
      }
    } else if (r.logged_in && ipCd.active) {
      finalReason = `账号已登录，但当前出口 IP 处于七麦风控冷却中（剩约 ${ipCd.remain_min} 分钟）`;
    }

    const out = {
      logged_in: r.logged_in,
      data_ok: r.logged_in ? dataOk : false,
      account_id: targetId,
      label: acct ? acct.label : targetId,
      username: r.username || '',
      realname: r.realname || '',
      isVip: !!r.isVip,
      reason: finalReason,
      ip_cooldown: ipCd,
      checked_at: checkedAt,
    };
    qimaiPool.setLoginResult(targetId, {
      ...out,
      reason: r.logged_in ? '登录态有效' : r.reason,
    });
    if (out.logged_in && targetId === store.active_id && cookie) {
      writeCookieCache(cookie, { username: out.username, account_id: targetId });
    }
    return out;
  } catch (e) {
    const out = {
      logged_in: false,
      data_ok: false,
      account_id: targetId,
      label: acct ? acct.label : targetId,
      reason: e.message || '七麦登录态检测失败',
      code: e.code || null,
      ip_cooldown: qimaiPool.getIpCooldown(),
      checked_at: checkedAt,
    };
    qimaiPool.setLoginResult(targetId, out);
    return out;
  }
}

module.exports = {
  QM_TO_CM_MARKET,
  CM_TO_QM_MARKET,
  QM_MARKET_NAME,
  QimaiError,
  analysis,
  readCookie,
  syncCookieFromCDP,
  fetchViaProxy,
  qimaiRequest,
  checkLogin,
};

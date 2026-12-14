/* 竞品监控平台 —— 前端逻辑 */
(function () {
  'use strict';

  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => Array.prototype.slice.call((r || document).querySelectorAll(s));
  const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ESC[c]);
  const num = (n) => Number(n || 0).toLocaleString('zh-CN');
  const fmtDate = (s) => (s ? String(s).slice(0, 10) : '—');
  const fmtSize = (v) => {
    const n = Number(v);
    if (!n || isNaN(n)) return v ? String(v) : '';
    if (n >= 1073741824) return (n / 1073741824).toFixed(2) + ' GB';
    if (n >= 1048576) return (n / 1048576).toFixed(1) + ' MB';
    if (n >= 1024) return (n / 1024).toFixed(0) + ' KB';
    return n + ' B';
  };
  const fmtTime = (iso) => {
    if (!iso) return '—';
    const d = new Date(iso);
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  };
  /** 数值型字段：null / '' 一律显示为 —，不要把「没采到」显示成 0 */
  const fmtNum = (n) => (n === null || n === undefined || n === '' ? '—' : num(n));
  /** App 图标（七麦返回的字段名是 logo）。加载失败时降级成占位方块 */
  const thumb = (a) => {
    if (!a || !a.logo) return '<span class="app-ico ph" title="未采到图标"></span>';
    return `<img class="app-ico" src="${esc(a.logo)}" alt="" loading="lazy" referrerpolicy="no-referrer"` +
      ` onerror="this.replaceWith(Object.assign(document.createElement('span'),{className:'app-ico ph',title:'图标加载失败'}))">`;
  };

  /* ==================== 下载量口径：把「没数据」和「0」分开 ==================== */

  /** 取某渠道的下载量覆盖统计（快照里没有就返回 null，按普通值处理） */
  function marketStat(marketName) {
    const m = (S.snap && S.snap.enrich && S.snap.enrich.markets) || null;
    return (m && m[marketName]) || null;
  }

  /** 把一条下载量渲染成带说明的单元格 */
  function dlCell(a, field) {
    const v = a[field];
    if (v === null || v === undefined || v === '') {
      const why = a.status_id === 2 ? '接口未返回该字段' : '已下架记录默认不补下载量（可在采集时设 DD_ENRICH_ONLY_ONLINE=0 全补）';
      return `<span class="dl-na" title="${esc(why)}">—</span>`;
    }
    const st = marketStat(a.market_name);
    if (v === 0 && st && st.no_download_coverage) {
      const r = Math.round((st.zero_rate || 0) * 100);
      return `<span class="dl-na" title="${esc(`${srcShort()}数据未覆盖「${a.market_name}」渠道的下载量（该渠道 ${r}% 的在架记录为 0）。此处的 0 不是真实下载量，是上游没给数据。`)}">—</span>`;
    }
    if (st && st.capped && v >= 10000) {
      return `<span class="dl-cap" title="${esc(`「${a.market_name}」渠道的下载量存在 10000 上限截断，此值为封顶值、非精确值（全站命中该值的记录全部落在华为）。`)}">≥${num(v)}</span>`;
    }
    // 沿用值：今日补全还没轮到这条，先显示上一日的下载量（否则整列空白，看着像没采到）
    if (a.download_stale) {
      return `<span class="dl-stale" title="${esc(`今日补全尚未覆盖到这条记录，显示的是 ${a.download_stale} 的下载量；补全逐条推进，跑到就会替换成最新值。`)}">${num(v)}<i>↺</i></span>`;
    }
    return num(v);
  }

  /**
   * 总下载量（自上线以来的累计下载量）。
   * 来源：App 详情接口的 download_times（2026-10-26 实测确认：一键AI成片 15 日趋势和 194，
   * download_times 1,132,678 —— 显然是累计口径，不是 15 天窗口）。
   * 每个 App 要多发一次请求，所以是分批补的：没轮到的显示 —，已抓到的一直沿用。
   */
  function totalCell(a) {
    if (typeof a.download_total !== 'number') {
      return `<span class="dl-na" title="${esc('总下载量要单独请求 App 详情接口，每条多一次调用，所以每天分批补。这条还没轮到，下次采集会继续补。')}">—</span>`;
    }
    const srcName = '七麦 app_download_num';
    const tip = `自上线以来累计下载量（${srcName}）` + (a.download_total_at ? '，抓取于 ' + a.download_total_at : '');
    const sub = a.download_total_at ? `<div class="delta-sub">${esc(a.download_total_at)}</div>` : '';
    return `<span title="${esc(tip)}">${num(a.download_total)}</span>${sub}`;
  }

  /**
   * 通用排序比较器。get 是「取字段值」的函数。
   *
   * 关键口径：**缺失值永远沉底**，不参与大小比较，且不受升降序影响。
   * 否则「按下载量降序」会把一大堆没数据的记录当成 0 顶到最前面 ——
   * 而它们其实是「上游没给」，不是「下载量为 0」。
   * 数字 0 是有效值，照常参与排序。
   */
  function cmpRows(dir, get) {
    const sign = dir === 'asc' ? 1 : -1;
    return (a, b) => {
      const va = get(a);
      const vb = get(b);
      const na = va === null || va === undefined || va === '';
      const nb = vb === null || vb === undefined || vb === '';
      if (na && nb) return 0;
      if (na) return 1;
      if (nb) return -1;
      if (typeof va === 'number' && typeof vb === 'number') return (va - vb) * sign;
      return String(va).localeCompare(String(vb), 'zh-CN') * sign;
    };
  }

  /** 明细页/报告页可排序字段的取值函数表（key → getter） */
  const SORT_VAL = {
    name: (a) => String(a.name || ''),
    bundle_id: (a) => String(a.bundle_id || ''),
    market: (a) => (a._grouped ? (Number(a.on_count || 0) * 100 + Number((a.channels || []).length || 0)) : String(a.market_name || '')),
    status: (a) => (a._grouped ? (a.status_id === 2 ? (1000 + Number(a.on_count || 0)) : 0) : Number(a.status_id || 0)),
    version: (a) => String(a.version || ''),
    dev: (a) => String(a._dev || ''),
    last_release_time: (a) => Number(a.last_release_time || 0),
    yesterday_download: (a) => (typeof a.yesterday_download === 'number' ? a.yesterday_download : null),
    download_7d: (a) => (typeof a.download_7d === 'number' ? a.download_7d : null),
    download_total: (a) => (typeof a.download_total === 'number' ? a.download_total : null),
    download_avg30: (a) => (typeof a.download_avg30 === 'number' ? a.download_avg30 : null),
  };

  /** 对列表按当前排序状态排序（比较器只构造一次，避免 2.7 万次比较里反复建闭包） */
  function sortList(list, scope, valMap) {
    const s = S.sort[scope] || { key: 'last_release_time', dir: 'desc' };
    const get = valMap[s.key] || (() => null);
    const cmp = cmpRows(s.dir, get);
    return list.sort((a, b) => {
      const r = cmp(a, b);
      if (r !== 0) return r;
      // 同值时用「名称@包名/渠道」兜底，保证翻页时顺序稳定（否则同值行会在页间漂移）
      return `${a.name}@${a.bundle_id || ''}@${a.market_id || ''}`
        .localeCompare(`${b.name}@${b.bundle_id || ''}@${b.market_id || ''}`, 'zh-CN');
    });
  }

  /** 文本类字段首次点击按升序（A→Z），数值/日期类按降序（大→小 / 新→旧） */
  const TEXT_SORT = ['name', 'bundle_id', 'market', 'dev', 'version', 'status_name'];

  /**
   * 点击表头切换排序。
   * 同列再点 → 反转方向；换列 → 按字段类型给默认方向。
   * 排序键与方向存进 S.sort[scope]，翻页/筛选用的是同一份状态，不会互相覆盖。
   */
  function setSort(scope, key) {
    const s = S.sort[scope] || (S.sort[scope] = { key: '', dir: 'desc' });
    if (s.key === key) s.dir = s.dir === 'asc' ? 'desc' : 'asc';
    else { s.key = key; s.dir = TEXT_SORT.indexOf(key) >= 0 ? 'asc' : 'desc'; }
    S.page[scope] = 1;
    if (scope === 'apps') renderApps();
    else renderReport(S.reportDate);
  }

  /** 表头：可点击排序的 th */
  function sortTh(scope, key, label, extraCls) {
    const s = S.sort[scope];
    const on = s && s.key === key;
    const arrow = on ? (s.dir === 'asc' ? '↑' : '↓') : '';
    const cls = [extraCls || '', 'th-sort', on ? 'on' : ''].filter(Boolean).join(' ');
    const tip = on
      ? `当前：${s.dir === 'asc' ? '升序' : '降序'}，点击切换`
      : '点击按此列排序（无数据的记录始终排在最后）';
    return `<th class="${cls}"><button type="button" class="th-in" data-sort="${key}" data-sort-scope="${scope}" title="${esc(tip)}">${label}<i class="arw">${arrow}</i></button></th>`;
  }

  /* 访问口令：服务器部署时用于保护控制台（本地模式不需要） */
  const TOKEN_KEY = 'cm_token';
  const getToken = () => { try { return localStorage.getItem(TOKEN_KEY) || ''; } catch (e) { return ''; } };
  const setToken = (t) => {
    try {
      if (t) localStorage.setItem(TOKEN_KEY, t);
      else localStorage.removeItem(TOKEN_KEY);
    } catch (e) { /* ignore */ }
  };

  /** 弹出访问口令输入界面 */
  function needToken() {
    const gate = $('#gate');
    if (!gate || !gate.hidden) return;
    gate.hidden = false;
    const inp = $('#gateInput');
    if (inp) { inp.value = ''; setTimeout(() => inp.focus(), 50); }
  }

  // 反代子路径前缀（如 /cm）
  const API_BASE = (function () {
    const m = location.pathname.match(/^(\/[a-z0-9_-]+)\//i);
    return m ? m[1] : '';
  })();

  async function api(path, opts) {
    const o = Object.assign({}, opts || {});
    const tk = getToken();
    if (tk) o.headers = Object.assign({}, o.headers || {}, { 'x-cm-token': tk });
    const r = await fetch(API_BASE + path, o);
    let j = null;
    try { j = await r.json(); } catch (e) { j = null; }
    if (r.status === 401) { needToken(); throw new Error('需要访问口令'); }
    if (!r.ok) {
      const err = new Error((j && j.error) || 'HTTP ' + r.status);
      err.status = r.status;
      err.body = j;
      throw err;
    }
    return j;
  }

  /* 主体在七麦数据的收录状态 */
  const COVERAGE = {
    ok: { cls: 'on', txt: '已收录' },
    no_apps: { cls: 'warn', txt: '在库无 App' },
    not_indexed: { cls: 'warn', txt: '未收录' },
    login_required: { cls: 'warn', txt: '登录失效' },
    account_limited: { cls: 'err', txt: '账号受限' },
    collect_error: { cls: 'err', txt: '采集失败' },
    pending: { cls: 'warn', txt: '待采集' },
  };
  const isQimaiSource = () => true;
  const srcShort = () => '七麦';
  const coverageTip = (cov) => {
    const map = {
      collect_error: '本次未取得完整有效响应，保留上次有效数据；这不代表主体未收录。',
      pending: '等待后续轮转批次采集（按 03:15 / 10:30 / 16:30 计划自动推进）。',
      ok: '该主体在七麦数据中存在，采集正常。',
      no_apps: '主体在七麦数据中有档案，但名下暂无 App 记录。',
      not_indexed: '七麦数据未收录该主体，其名下 App 未进入七麦库 —— 不是脚本故障。',
      login_required: '七麦登录态已失效，请在七麦账号池使用账密重新登录。',
      account_limited: '七麦账号当前处于限流冷却期，冷却结束后自动恢复。',
    };
    return map[cov] || '';
  };
  const coverageBadge = (d) => {
    const c = COVERAGE[d.coverage] || COVERAGE.ok;
    return `<span class="badge ${c.cls}" title="${esc(coverageTip(d.coverage))}">${c.txt}</span>`;
  };
  const abnormalDevs = () => ((S.snap && S.snap.developers) || []).filter((d) => {
    if (!d.coverage || d.coverage === 'ok') return false;
    if (isQimaiSource() && d.coverage === 'pending') return false;
    return true;
  });
  /**
   * 采集异常提示条。
   * 异常主体可能多达几十家（例：28 家「未收录」），全部铺开会把首屏挤掉，
   * 所以默认只显示一行摘要（按收录状态归类计数），点标题行才展开看具体主体。
   * 展开状态放在 S.noticeOpen，重绘整页时不会丢。
   */
  /**
   * 「数据保留」提示条：本次采集没采到的主体沿用了上次的数据，
   * 必须告诉用户「现在看到的是哪天的数据」，否则会被当成实时数据误读。
   * 数据来自快照顶层 stale 字段（04-collect 的 mergeCarryOver 写入）。
   */
  const staleBox = () => {
    const st = S.snap && S.snap.stale;
    if (!st || !st.count) return '';
    const total = (S.snap.developers || []).length || 1;
    const isQmRotation = isQimaiSource() && /轮转|快采/.test(st.reason || '');
    if (isQmRotation) {
      const collected = (S.snap.developers || []).filter((d) => d.coverage === 'ok').length;
      return `<div class="notice open">
        <div class="notice-hd">
          <span class="notice-title">${ic('info')}七麦分批轮转采集中：已覆盖 ${collected} / ${total} 家主体</span>
          <span class="notice-sum">其余 ${st.count} 家将按定时批次（03:15 / 10:30 / 16:30）陆续更新，可在「采集中心」查看进度</span>
        </div>
      </div>`;
    }
    // 大面积未采集（≥50% 主体）不是「个别失败」，而是采集链路断了 ——
    // 这种时候页面看起来完全正常、数字也都在，最容易被误读成实时数据。
    // 所以按占比分级：小面积用细提示条，大面积升级成非点不可、不能忽略的红条。
    const ratio = st.count / total;
    const isOutage = ratio >= 0.5;
    const title = isOutage
      ? `${ic('alert')}采集未成功：${st.count} / ${total} 家主体（${Math.round(ratio * 100)}%）仍显示 ${esc(st.since)} 的旧数据`
      : `${ic('info')}${st.count} 家主体本次采集未成功，当前显示的是 ${esc(st.since)} 的数据`;
    const action = isOutage
      ? (isQimaiSource() ? '请在右上角七麦账号池检查可采集状态，或前往「采集中心」查看。' : '请在右上角账号池检查登录或额度，然后重新采集。')
      : '采到新数据后会自动替换。';
    return `<div class="notice open ${isOutage ? 'err' : 'warn'}">
      <div class="notice-hd">
        <span class="notice-title">${title}</span>
        <span class="notice-sum">${esc(st.reason || '')} · ${action}</span>
      </div>
    </div>`;
  };

  const noticeBox = () => {
    const list = abnormalDevs();
    if (!list.length) return '';

    // 按收录状态归类：同类原因文案完全相同，合并成计数即可
    const groups = {};
    list.forEach((d) => {
      const k = d.coverage || 'unknown';
      (groups[k] = groups[k] || []).push(d);
    });
    const summary = Object.keys(groups)
      .map((k) => `${groups[k].length} 家 ${(COVERAGE[k] || {}).txt || k}`)
      .join(' · ');

    const open = !!S.noticeOpen;
    // 「未收录/在库无 App」是上游既有状态，不是故障；「登录失效/账号受限」是本次采集失败，
    // 需要用户操作 —— 两类标题与引导必须分开，不能都写成「非脚本故障」。
    const actionable = list.some((d) => d.coverage === 'login_required' || d.coverage === 'account_limited' || d.coverage === 'collect_error');
    const body = open
      ? `<ul class="notice-list">
        ${list.map((d) => `<li><b>${esc(d.name)}</b> <span class="badge ${(COVERAGE[d.coverage] || {}).cls || 'warn'}">${(COVERAGE[d.coverage] || {}).txt || d.coverage}</span><span class="notice-why">${esc(coverageTip(d.coverage))}</span></li>`).join('')}
      </ul>`
      : `<div class="notice-brief">${actionable
        ? '部分主体本次没采到，页面已沿用上次数据。'
        : `均为${srcShort()}数据侧「无档案 / 无 App」。`}</div>`;

    return `<div class="notice${open ? ' open' : ''}">
      <button type="button" class="notice-hd" data-notice-toggle="1" aria-expanded="${open}">
        <span class="notice-title">${ic('alert')}${list.length} 家主体${actionable ? '本次采集失败' : '采集异常，非脚本故障'}</span>
        <span class="notice-sum">${summary}</span>
        <span class="notice-btn">${open ? '收起 ▴' : '展开 ▾'}</span>
      </button>
      ${body}
    </div>`;
  };

  /** 「下载量为什么有空」说明条（渠道覆盖统计由采集脚本写进 snapshot.enrich.markets）。 */
  const dlNoteBox = () => {
    const m = (S.snap && S.snap.enrich && S.snap.enrich.markets) || null;
    if (!m) return '';
    const keys = Object.keys(m).filter((k) => marketRank(k) < 99);
    const bad = keys.filter((k) => m[k].no_download_coverage).sort((a, b) => m[b].total - m[a].total);
    if (!bad.length) return '';

    const summary = S.snap && S.snap.overview;
    const apps = summary ? [] : allApps();
    const onCount = summary ? summary.onShelf : apps.filter((a) => a.status_id === 2).length;
    const offCount = summary ? summary.records - onCount : apps.length - onCount;
    const onNoCover = bad.reduce((s, k) => s + m[k].zero + m[k].no_data, 0);
    const capped = bad.reduce((s, k) => s + (m[k].capped || 0), 0);

    const detail = bad.map((k) => {
      const o = m[k];
      return `<li><b>${esc(k)}</b>：在架 ${num(o.total)} 条中 ${num(o.zero + o.no_data)} 条（${Math.round(o.zero_rate * 100)}%）拿不到下载量` +
        (o.capped ? `，其中 ${o.capped} 条返回封顶值 <b>10000</b>（界面已用 ≥ 标注）` : '') + '</li>';
    }).join('');

    const on = !!S.dlNoteOpen;
    const isQm = S.source === 'qimai';
    return `<div class="notice dl-note${on ? ' open' : ''}">
      <button type="button" class="notice-hd" data-dl-toggle="1" aria-expanded="${on}">
        <span class="notice-title">${ic('info')}下载量空值来自上游渠道未覆盖</span>
        <span class="notice-sum">${bad.map((k) => esc(k)).join(' · ')}</span>
        <span class="notice-btn">${on ? '收起 ▴' : '展开 ▾'}</span>
      </button>
      ${on ? `<ul class="notice-list">
        ${detail}
        ${isQm ? '<li>七麦数据不包含 <b>荣耀</b> 渠道，其余 4 个渠道在架记录已采近 7 日日下载。</li>' : ''}
        <li>已下架记录 <b>${num(offCount)}</b> 条默认不补下载量。</li>
        <li>在架 ${num(onCount)} 条里，因渠道未覆盖而无数据的约 <b>${num(onNoCover)}</b> 条${capped ? `，另有 ${capped} 条为封顶值` : ''}。</li>
      </ul>` : ''}
    </div>`;
  };

  const S = {
    source: 'qimai',
    meta: null, snap: null, diff: null, diffLoading: false,
    qimaiLogin: null,
    // 下载趋势（键 bundle_id@market_id）单独按需加载：只有项目对比页要看，
    // 混在快照里会让首屏多背 ~7MB 原始 / 0.7MB gzip 的载荷。
    trends: null, trendsLoading: false,
    tab: 'overview',
    filter: { dev: '', market: '', status: '', q: '' },
    // 变更报告页（合并总表）的筛选/排序/展开状态
    rep: { dev: '', market: '', status: '', change: '', days: '', q: '', sort: 'desc', open: {} },
    // 分页页码（明细页 / 报告页各一份）。全量 2.7 万行一次性插 DOM 会把浏览器卡死，
    // 因此两张表都只渲染当前页（PG_SIZE 行），筛选变化时回到第 1 页。
    page: { apps: 1, rep: 1 },
    // 表头排序状态（明细页 / 报告页各一份）。默认按最后更新倒序，与改动前行为一致。
    sort: {
      apps: { key: 'last_release_time', dir: 'desc' },
      rep: { key: 'last_release_time', dir: 'desc' },
    },
    // 项目对比页状态：当前项目 id、渠道筛选、被隐藏的曲线、编辑态
    proj: { cur: null, market: '', hidden: {}, editing: false, draft: null, kpiSort: 'download_7d' },
    noticeOpen: false,    // 总览「采集异常」提示条是否展开（默认收起，避免几十行铺满首屏）
    dlNoteOpen: false,    // 「下载量为什么有空」说明条是否展开
    _flat: null,          // allApps() 的扁平缓存（避免每次筛选重建 2.7 万个对象）
    _flatSnap: null,      // 缓存对应的快照引用，快照变了自动失效
    repRaw: false,        // true = 显示 Markdown 报告原文
    changes: { from: undefined, to: undefined },
    chg: { market: '', type: '', tag: '', dev: '', q: '', limit: 100 },   // 变更中心扁平表筛选；tag=内容筛选（改名/改图标/新增上架…）；limit=渲染行数上限（防卡死）
    reportDate: null,
    pollTimer: null,
    loginPollTimer: null,
    lookup: null,
    login: null,          // { logged_in, reason, code, checked_at }
    ccFilter: 'all',      // 采集中心主体流水筛选：all / running / ok / err
    readonly: false,      // 局域网访客 = true，隐藏全部写操作入口
  };

  /** 单页行数。100 行 ≈ 1000 个 DOM 节点，浏览器可瞬时渲染 */
  const PG_SIZE = 100;

  /* ============================ 提示 ============================ */
  function toast(msg, type) {
    const box = $('#toast');
    const el = document.createElement('div');
    el.className = 'toast ' + (type || '');
    el.textContent = msg;
    box.appendChild(el);
    setTimeout(() => { el.style.opacity = '0'; el.style.transition = 'opacity .3s'; }, 2600);
    setTimeout(() => el.remove(), 3000);
  }

  // 白名单必须与 index.html 里 ic-sprite 的 symbol id 一致；动态名先校验再拼，防止属性注入
  const IC_NAMES = new Set(['grid', 'list', 'chart', 'swap', 'eye', 'doc', 'users', 'plus',
    'refresh', 'play', 'x', 'alert', 'info', 'inbox', 'check', 'chev', 'qr', 'trash']);
  const ic = (name) => (IC_NAMES.has(name)
    ? `<svg class="ic" aria-hidden="true"><use href="#i-${name}"/></svg>` : '');

  /* ============================ 渠道顺序 ============================ */
  const marketList = () => (S.meta && S.meta.markets) || [];
  const marketRank = (name) => {
    const i = marketList().findIndex((m) => m.name === name);
    return i < 0 ? 99 : i;
  };
  /** 渠道名去重后按固定顺序（OPPO / vivo / 华为 / 小米 / 荣耀）排列 */
  const orderMarkets = (names) => Array.from(new Set(names.filter(Boolean)))
    .sort((a, b) => marketRank(a) - marketRank(b) || String(a).localeCompare(String(b), 'zh-CN'));

  /* ============================ 弹窗 ============================ */
  const modalReturn = new Map();
  function openModal(m) {
    if (!m) return;
    if (m.hidden) modalReturn.set(m, document.activeElement);
    m.hidden = false;
    const first = m.querySelector('[data-autofocus]') || m.querySelector('button:not([disabled]):not([data-close]), input, select') || m.querySelector('[data-close]');
    if (first) setTimeout(() => first.focus(), 0);
  }
  function closeModal(m) {
    if (!m || m.hidden) return;
    m.hidden = true;
    m.dispatchEvent(new Event('modal-close'));
    const back = modalReturn.get(m);
    modalReturn.delete(m);
    if (back && back.focus && document.contains(back)) back.focus();
  }
  const topModal = () => $$('.modal').filter((m) => !m.hidden).pop() || null;

  /** 页内确认框（替代 window.confirm）。返回 Promise<boolean> */
  function askConfirm(o) {
    const m = $('#confirmModal');
    if (!m) return Promise.resolve(window.confirm((o.title || '') + '\n' + (o.body || '')));
    $('#confirmTitle').textContent = o.title || '请确认';
    $('#confirmBody').textContent = o.body || '';
    const yes = $('#confirmYes');
    yes.textContent = o.okText || '确定';
    yes.className = 'btn ' + (o.danger ? 'danger-solid' : 'primary');
    return new Promise((resolve) => {
      let done = false;
      const finish = (v) => {
        if (done) return;
        done = true;
        yes.removeEventListener('click', onYes);
        m.removeEventListener('modal-close', onClose);
        if (v) closeModal(m);
        resolve(v);
      };
      const onYes = () => finish(true);
      const onClose = () => finish(false);
      yes.addEventListener('click', onYes);
      m.addEventListener('modal-close', onClose);
      openModal(m);
      setTimeout(() => (o.danger ? $('#confirmNo') : yes).focus(), 0);
    });
  }

  const srcParam = () => '';
  const fetchMeta = () => api('/api/meta');

  const QM_ACCT_STATUS = {
    ok: { cls: 'ok', txt: '可采集' },
    unknown: { cls: 'off', txt: '待检测' },
    limited: { cls: 'err', txt: '不可采集 · 冷却中' },
    expired: { cls: 'warn', txt: '不可采集 · 需重登' },
    empty: { cls: 'warn', txt: '不可采集 · 未登录' },
  };

  function paintQimaiPoolChip(d) {
    if (S.source !== 'qimai') return;
    const list = (d && d.accounts) || [];
    const active = list.find((a) => a.id === d.active_id) || list[0];
    const usable = d && d.usable != null ? d.usable : list.filter((a) => a.usable).length;
    const total = d && d.total != null ? d.total : list.length;
    const ipCd = (d && d.ip_cooldown) || null;
    const label = active ? (active.username || active.label || active.id) : '未配置';
    if (ipCd && ipCd.active) {
      paintLoginChip('warn', `七麦 IP 冷却 (剩 ${ipCd.remain_min}m)`);
    } else {
      const state = !active || !active.usable ? (usable > 0 ? 'warn' : 'off') : 'on';
      paintLoginChip(state, `七麦 ${label} (${usable}/${total})`);
    }
    const el = $('#topLogin');
    if (el) {
      const acctLines = list.map((a) => `${a.active ? '★ ' : ''}${a.label}：${(QM_ACCT_STATUS[a.status] || QM_ACCT_STATUS.unknown).txt}`);
      if (ipCd && ipCd.active) {
        acctLines.unshift(`出口 IP 冷却中（${ipCd.banip || ipCd.proxy_key}，剩约 ${ipCd.remain_min} 分钟）`);
      }
      el.title = acctLines.join('\n') || '七麦账号池';
    }
    const barTxt = $('#qmCollectAcctTxt');
    if (barTxt && active) {
      barTxt.innerHTML = `当前使用：<b>${esc(active.label)}</b>（${esc(active.username || active.id)} · ${(QM_ACCT_STATUS[active.status] || QM_ACCT_STATUS.unknown).txt}）`;
    }
  }

  function qimaiAcctCardHtml(a, totalCount) {
    const st = QM_ACCT_STATUS[a.status] || QM_ACCT_STATUS.unknown;
    const login = a.login || {};
    const when = a.limited && a.limited_until
      ? '冷却至 ' + fmtUntil(a.limited_until)
      : (login.checked_at ? '检测于 ' + fmtUntil(login.checked_at) : '');
    const reason = a.limited ? a.last_reason : (login.reason || '');
    const statusDesc = a.usable
      ? '可正常执行采集'
      : (reason || (a.status === 'empty' ? '未登录，请使用账密登录' : '当前不可采集，请使用账密重登'));
    const id = esc(a.id);
    return `<div class="acct-row" data-qm-row="${id}">
      <div class="acct-hd">
        <b>${esc(a.label)}</b><span class="acct-id">${id}</span>
        ${a.active ? '<span class="qm-acct-active">当前使用</span>' : ''}
        <span class="acct-tag ${st.cls}">${esc(st.txt)}</span>
        ${a.isVip ? '<span class="badge on">VIP</span>' : ''}
        ${a.has_saved_creds ? `<span class="badge-vault" title="已加密托管账密 ${esc(a.saved_user_masked || '')}，支持一键重登与自动保活">已托管账密${a.saved_user_masked ? ' ' + esc(a.saved_user_masked) : ''}</span>` : ''}
        ${when ? `<span class="acct-when">${esc(when)}</span>` : ''}
      </div>
      <div class="acct-reason">${a.username ? `七麦账号：<b>${esc(a.username)}</b> · ` : ''}${esc(statusDesc)}</div>
      <div class="acct-ops">
        <button class="btn sm ${a.active ? '' : 'primary'}" type="button" data-qm-activate="${id}" ${a.active ? 'disabled' : ''}>${a.active ? '当前使用中' : '设为当前'}</button>
        <button class="btn sm" type="button" data-qm-check="${id}">检测能否采集</button>
        ${a.has_saved_creds ? `<button class="btn sm primary" type="button" data-qm-relogin="${id}" title="使用已加密托管的账密直接重登">一键重登</button>` : ''}
        <button class="btn sm" type="button" data-qm-pwd="${id}">账密登录</button>
        ${a.limited ? `<button class="btn sm" type="button" data-qm-clear="${id}">解除冷却</button>` : ''}
        ${totalCount > 1 ? `<button class="btn sm danger" type="button" data-qm-del="${id}">${ic('trash')}删除</button>` : ''}
      </div>
    </div>`;
  }

  function paintQimaiSettingsAndCooldown(d) {
    const st = (d && d.settings) || {};
    const cd = (d && d.ip_cooldown) || {};
    const gapEl = $('#qmGapMs');
    const sliceEl = $('#qmSliceSize');
    const proxyEl = $('#qmProxyUrl');
    if (gapEl && document.activeElement !== gapEl && st.min_gap_ms != null) gapEl.value = st.min_gap_ms;
    if (sliceEl && document.activeElement !== sliceEl && st.slice_size != null) sliceEl.value = st.slice_size;
    if (proxyEl && document.activeElement !== proxyEl) proxyEl.value = st.proxy_masked || '';

    const sliceN = $('#qmOptSliceN');
    if (sliceN && st.slice_size != null) sliceN.textContent = `每批 ${st.slice_size} 家`;
    const sliceD = $('#qmOptSliceD');
    if (sliceD && st.slice_size != null) {
      sliceD.textContent = `间隔 ${st.min_gap_ms || 1800}ms · 每批 ${st.slice_size} 家 · ${st.has_proxy ? '走代理' : '直连'}（仅采在架包名）`;
    }

    const warnMsg = cd.active
      ? `出口 IP（${cd.banip || cd.proxy_key}）正处于七麦风控冷却中，剩约 ${cd.remain_min} 分钟（账号本身正常；可等待解封或配置代理 IP）。`
      : '';
    const ipWarn = $('#qmIpWarn');
    const ipWarnTxt = $('#qmIpWarnTxt');
    if (ipWarn && ipWarnTxt) {
      ipWarn.hidden = !cd.active;
      ipWarnTxt.textContent = warnMsg;
    }
    const cWarn = $('#qmCollectIpWarn');
    if (cWarn) {
      cWarn.hidden = !cd.active;
      cWarn.textContent = warnMsg;
    }
  }

  async function loadQimaiAccts() {
    let d;
    try { d = await api('/api/qimai/accounts'); } catch (e) { paintLoginChip('err', '七麦账号池未知'); return null; }
    S.qimaiAccts = d;
    paintQimaiPoolChip(d);
    paintQimaiSettingsAndCooldown(d);
    const sum = $('#qmAcctSum');
    if (sum) sum.textContent = `${d.usable}/${d.total} 可采集`;
    const box = $('#qmAcctList');
    if (box) {
      const list = d.accounts || [];
      box.innerHTML = list.map((a) => qimaiAcctCardHtml(a, list.length)).join('') || '<div class="acct-empty">还没有七麦账号</div>';
    }
    return d;
  }

  async function saveQimaiSettings() {
    const btn = $('#qmSettingsSave');
    if (btn) btn.disabled = true;
    try {
      const min_gap_ms = Number($('#qmGapMs').value);
      const slice_size = Number($('#qmSliceSize').value);
      const proxy_url = ($('#qmProxyUrl').value || '').trim();
      const r = await api('/api/qimai/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ min_gap_ms, slice_size, proxy_url }),
      });
      toast('七麦节奏与代理配置已保存', 'ok');
      paintQimaiSettingsAndCooldown(r);
      await loadQimaiAccts();
    } catch (e) {
      toast(e.message, 'err');
    }
    if (btn) btn.disabled = false;
  }

  async function clearQimaiIpCooldown() {
    try {
      await api('/api/qimai/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'clear-ip-cooldown' }),
      });
      toast('已清除本地 IP 冷却记录', 'ok');
      await loadQimaiAccts();
    } catch (e) {
      toast(e.message, 'err');
    }
  }

  async function openQimaiAccts() {
    openModal($('#qimaiAcctModal'));
    await loadQimaiAccts();
  }

  async function addQimaiAcct() {
    const lblEl = $('#qmAcctLabel');
    const uEl = $('#qmAcctUser');
    const pEl = $('#qmAcctPass');
    const scEl = $('#qmAcctSaveCred');
    const label = lblEl ? lblEl.value.trim() : '';
    const user = uEl ? uEl.value.trim() : '';
    const pass = pEl ? pEl.value : '';
    const save_cred = scEl ? scEl.checked : true;
    if (!user || !pass) {
      toast('请输入七麦账号和密码', 'err');
      return;
    }
    const btn = $('#qmAcctAdd');
    if (btn) btn.disabled = true;
    try {
      const r = await api('/api/qimai/accounts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'add', label, user, pass, save_cred }),
      });
      if (lblEl) lblEl.value = '';
      if (uEl) uEl.value = '';
      if (pEl) pEl.value = '';
      if (r.login_ok === true) {
        toast('已添加七麦账号「' + (r.account.label || r.account.id) + '」并完成账密登录', 'ok');
      } else if (r.login_ok === false) {
        toast('账号已添加，但账密登录未完成：' + (r.login_error || '请检查账号密码后重试'), 'err');
      } else {
        toast('已添加七麦账号「' + (r.account.label || r.account.id) + '」', 'ok');
      }
      await loadQimaiAccts();
    } catch (e) { toast(e.message, 'err'); }
    if (btn) btn.disabled = false;
  }

  async function qimaiAcctAction(payload, okMsg, btn) {
    if (btn) { btn.disabled = true; btn.classList.add('loading'); }
    try {
      const r = await api('/api/qimai/accounts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (r && r.status && payload.action !== 'activate') {
        if (r.status.logged_in && r.status.data_ok === false) {
          toast(r.status.reason || `账号 ${r.status.username} 已登录，但当前出口 IP 处于七麦风控冷却中`, 'err');
        } else if (r.status.logged_in) {
          toast(`检测通过：${r.status.username || r.status.account_id}（账号与业务接口均正常）`, 'ok');
        } else {
          toast(r.status.reason || '登录态无效', 'err');
        }
      } else if (okMsg) {
        toast(okMsg, 'ok');
      }
      await loadQimaiAccts();
    } catch (e) {
      toast(e.message, 'err');
      if (btn) { btn.disabled = false; btn.classList.remove('loading'); }
    }
  }

  async function delQimaiAcct(id) {
    if (!(await askConfirm({ title: '删除七麦账号？', body: '删除后不可恢复，但不会影响已采集的快照数据。', okText: '删除', danger: true }))) return;
    try {
      await api('/api/qimai/accounts?id=' + encodeURIComponent(id), { method: 'DELETE' });
      toast('已移除七麦账号 ' + id, 'ok');
      await loadQimaiAccts();
    } catch (e) { toast(e.message, 'err'); }
  }

  function openQimaiPwdLogin(id) {
    const m = $('#qmPwdModal');
    if (!m) return;
    const acct = ((S.qimaiAccts && S.qimaiAccts.accounts) || []).find((a) => a.id === id);
    m.dataset.acct = id;
    $('#qmPwdAcct').textContent = (acct && acct.label) || id;
    $('#qmPwdUser').value = (acct && acct.username) || '';
    $('#qmPwdPass').value = '';
    if ($('#qmPwdSave')) $('#qmPwdSave').checked = true;
    openModal(m);
    setTimeout(() => { const u = $('#qmPwdUser'); if (u) u.focus(); }, 60);
  }

  async function submitQimaiPwdLogin() {
    const m = $('#qmPwdModal');
    const id = m && m.dataset.acct;
    const user = ($('#qmPwdUser').value || '').trim();
    const pass = $('#qmPwdPass').value || '';
    const save_cred = $('#qmPwdSave') ? $('#qmPwdSave').checked : true;
    if (!id || !user || !pass) { toast('请输入七麦账号和密码', 'err'); return; }
    const btn = $('#qmPwdSubmit');
    btn.disabled = true; btn.classList.add('loading');
    try {
      const r = await api('/api/qimai/accounts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'password-login', id, user, pass, save_cred }),
      });
      $('#qmPwdPass').value = '';
      closeModal(m);
      const u = (r && r.status && r.status.username) || user;
      toast(`七麦登录成功：${u}${save_cred ? '（已加密托管）' : ''}`, 'ok');
      await loadQimaiAccts();
    } catch (e) {
      $('#qmPwdPass').value = '';
      toast(e.message, 'err');
    } finally {
      btn.disabled = false; btn.classList.remove('loading');
    }
  }

  async function refreshQimaiLogin(sync = false) {
    paintLoginChip('checking', '七麦检测…');
    try {
      if (sync) await api('/api/qimai/status?sync=1');
      return await loadQimaiAccts();
    } catch (e) {
      paintLoginChip('err', '七麦状态未知');
      return null;
    }
  }

  /* ============================ 顶栏 / 导航 ============================ */
  function renderTop() {
    const m = S.meta || {};
    const gen = S.snap && S.snap.generated_at;
    const srcLabel = '七麦';
    $('#topMeta').innerHTML = m.latestDate
      ? `监控主体 <b>${m.watchlist.length}</b> 家 &nbsp;·&nbsp; ${srcLabel}最新快照 <b>${m.latestDate}</b> &nbsp;·&nbsp; 采集于 <b>${fmtTime(gen)}</b>`
      : `监控主体 <b>${(m.watchlist || []).length}</b> 家 &nbsp;·&nbsp; ${srcLabel}暂无快照`;
    const n = S.diff && !S.diff.isBaseline ? S.diff.total : 0;
    $('#navChanges').textContent = n || '';
    $('#navWatch').textContent = m.watchlist ? m.watchlist.length : '';
    const np = $('#navProj');
    if (np) np.textContent = (m.projects && m.projects.length) || '';
  }

  /** 局域网共享提示条：明确告诉本机该把哪个地址发给同事
   *  —— 本机必须用 127.0.0.1 打开（否则自己也会被判成访客变只读），
   *     所以地址栏里那个地址对同事是无效的。 */
  function renderShareBar() {
    const bar = $('#shareBar');
    if (!bar) return;
    const urls = (S.meta && S.meta.share_urls) || [];
    if (S.readonly || !urls.length) { bar.hidden = true; return; }
    const url = urls[0];
    $('#shareUrl').textContent = url;
    bar.hidden = false;
    if (urls.length > 1) bar.title = '检测到多个网卡，可用地址：\n' + urls.join('\n');
    const btn = $('#shareCopy');
    if (btn) {
      btn.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(url);
          toast('已复制分享地址：' + url, 'ok');
        } catch (e) {
          window.prompt('手动复制这个地址发给同事：', url);
        }
      });
    }
  }

  async function switchTab(tab) {
    clearTimeout(S.ccTimer);
    S.tab = tab;
    $$('.nav-item').forEach((el) => el.classList.toggle('active', el.dataset.tab === tab));
    $$('.page').forEach((el) => el.classList.toggle('active', el.id === 'page-' + tab));
    location.hash = tab;
    const needsApps = ['apps', 'projects', 'report'].includes(tab);
    const needsDiff = tab === 'changes' || tab === 'report';
    if ((needsApps && S.snap && S.snap._view === 'overview') || (needsDiff && (!S.diff || S.diff._summary))) {
      $('#page-' + tab).innerHTML = '<div class="skeleton">正在加载本页数据…</div>';
      const pending = [];
      if (needsApps && S.snap && S.snap._view === 'overview') pending.push(loadSnapshot(S.snap.date, 'slim'));
      if (needsDiff && (!S.diff || S.diff._summary)) pending.push(loadDiff());
      await Promise.all(pending);
      if (S.tab !== tab) return;
    }
    renderAll();
    // 下载趋势只有本页要用：首次进入时按需拉（~0.7MB），到位后重画。
    // 放在这里而不是 boot 里，是为了不让首屏替这个页面背 7MB 的载荷。
    if (tab === 'projects' && !S.trends) {
      renderProjects();                       // 先画「趋势加载中」的骨架
      loadTrends().then(() => { if (S.tab === 'projects') renderProjects(); });
    }
  }

  /* ============================ 总览 ============================ */
  /**
   * 把快照摊平成 App 列表（附加 _dev = 主体名）。
   * 摊平结果缓存到 S._flat：全量 2.7 万条时每次调用都要 Object.assign 2.7 万次，
   * 而筛选/搜索/切页都会调它，必须缓存。快照换了（S.snap 引用变化）自动失效。
   */
  function allApps(devNames) {
    if (S._flat === null || S._flatSnap !== S.snap) {
      const out = [];
      ((S.snap && S.snap.developers) || []).forEach((d) => {
        (d.apps || []).forEach((a) => out.push(Object.assign({}, a, {
          _dev: d.name, _devUrl: d.page_url || '',
        })));
      });
      S._flat = out;
      S._flatSnap = S.snap;
    }
    if (!devNames || !devNames.length) return S._flat;
    return S._flat.filter((a) => devNames.indexOf(a._dev) >= 0);
  }

  function marketOf(id, fallback) {
    return fallback || '渠道' + id;
  }

  /** 七麦数据 App 详情页 URL */
  function appUrlOf(a) {
    if (!a || !a.qimai_app_id) return '';
    return 'https://www.qimai.cn/andapp/baseinfo/appid/' + encodeURIComponent(a.qimai_app_id);
  }

  function qimaiSamePubUrl(aid) {
    return aid ? ('https://www.qimai.cn/andapp/samePubApp/appid/' + encodeURIComponent(String(aid))) : '';
  }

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

  function qimaiLatestAppId(apps, seedAppIds) {
    let bestAid = '';
    let bestTs = -1;
    let bestOn = -1;
    let bestTot = -1;
    (apps || []).forEach((a) => {
      const aid = a && a.qimai_app_id ? String(a.qimai_app_id).trim() : '';
      if (!aid) return;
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
    });
    if (bestAid) return bestAid;
    const seeds = Array.isArray(seedAppIds) ? seedAppIds : [];
    for (let i = 0; i < seeds.length; i++) {
      const s = String(seeds[i] || '').trim();
      if (s) return s;
    }
    return '';
  }

  function qimaiDevPageUrl(devObj, wlItem) {
    const aid = qimaiLatestAppId(devObj && devObj.apps, wlItem && wlItem.seed_app_ids);
    if (aid) return qimaiSamePubUrl(aid);
    if (devObj && devObj.page_url && /\/samePubApp\/appid\//i.test(devObj.page_url)) return devObj.page_url;
    return '';
  }

  function renderOverview() {
    const page = $('#page-overview');
    if (!S.snap) {
      page.innerHTML = emptyBox('📭', '暂无快照数据',
        S.readonly ? '服务端还没有采集过快照，请联系维护者。' : '在「监控清单」页点击「立即采集」抓取第一份数据。');
      return;
    }

    const srcLabel = '七麦';
    const devs = S.snap.developers || [];
    const summary = S.snap.overview;
    const apps = summary ? [] : allApps();
    const records = summary ? summary.records : apps.length;
    const onShelf = summary ? summary.onShelf : apps.filter((a) => a.status_id === 2).length;
    const offShelf = summary ? summary.offShelf : apps.filter((a) => a.status_id === 3).length;
    const bundles = summary ? summary.uniqueApps : new Set(apps.map((a) => a.bundle_id).filter(Boolean)).size;
    const changed = S.diff && !S.diff.isBaseline ? S.diff.total : null;

    // 渠道聚合
    const mk = {};
    marketList().forEach((m) => { mk[m.name] = { on: 0, off: 0, id: m.id }; });
    if (summary) (summary.markets || []).forEach((m) => { mk[m.name] = { on: m.on, off: m.off, id: m.id }; });
    apps.forEach((a) => {
      const k = marketOf(a.market_id, a.market_name);
      mk[k] = mk[k] || { on: 0, off: 0, id: a.market_id };
      if (a.status_id === 2) mk[k].on++; else mk[k].off++;
    });
    const mkList = orderMarkets(Object.keys(mk)).map((k) => ({ name: k, v: mk[k] }));
    const maxTot = Math.max(1, ...mkList.map((x) => x.v.on + x.v.off));

    const kpis = `
      <div class="kpis">
        <div class="kpi">
          <div class="label">监控主体</div>
          <div class="val">${num(devs.length)}<small>家</small></div>
          <div class="foot">来源：watchlist-qimai.json</div>
        </div>
        <div class="kpi k2">
          <div class="label">App × 渠道 记录</div>
          <div class="val">${num(records)}<small>条</small></div>
          <div class="foot">去重 App ${num(bundles)} 个</div>
        </div>
        <div class="kpi k3">
          <div class="label">在架 / 已下架</div>
          <div class="val">${num(onShelf)}<small>/ ${num(offShelf)}</small></div>
          <div class="foot">在架占比 ${records ? ((onShelf / records) * 100).toFixed(1) : 0}%</div>
        </div>
        <div class="kpi k4">
          <div class="label">最近一次对比变更</div>
          <div class="val">${changed === null ? '—' : num(changed)}<small>处</small></div>
          <div class="foot">${S.diff && S.diff.isBaseline ? '尚未建立对比基准' : (S.diff ? fmtDate(S.diff.prevFile) + ' → ' + fmtDate(S.diff.curFile) : '—')}</div>
        </div>
      </div>`;

    const bars = mkList.length ? `
      <div class="card">
        <header><h3>渠道分布</h3><span class="sub">按在架 / 已下架拆分</span></header>
        <div class="body">
          <div class="legend"><span><i style="background:#16a34a"></i>在架</span><span><i style="background:#cbd5e1"></i>已下架</span></div>
          <div class="bars">
            ${mkList.map((x) => {
              const tot = x.v.on + x.v.off;
              return `<div class="bar-row">
                <span><span class="market m${x.v.id}">${esc(x.name)}</span></span>
                <span class="bar-track">
                  <i class="on" style="width:${(x.v.on / maxTot) * 100}%"></i>
                  <i class="off" style="width:${(x.v.off / maxTot) * 100}%"></i>
                </span>
                <span class="n"><b>${x.v.on}</b> / ${x.v.off}</span>
              </div>`;
            }).join('')}
          </div>
        </div>
      </div>` : '';

    const wlByName = {};
    ((S.meta && S.meta.watchlist) || []).forEach((w) => {
      if (w && w.name) wlByName[w.name] = w;
    });

    const devTable = `
      <div class="card">
        <header><h3>主体概览</h3><span class="sub">${devs.length} 家主体</span>
          <span class="right"><button class="btn sm ro-hide" data-goto="watch">＋ 添加主体</button></span>
        </header>
        <div class="body tight">
          <div class="tbl-wrap">
            <table class="dt">
              <thead><tr>
                <th>主体名称</th><th>开发者 ID</th><th>${srcLabel}收录</th>
                <th class="num">App×渠道</th><th class="num">去重 App</th>
                <th class="num">在架</th><th class="num">已下架</th><th>来源页</th>
              </tr></thead>
              <tbody>
                ${devs.map((d) => {
                  const devHref = qimaiDevPageUrl(d, wlByName[d.name]);
                  const devLinkHtml = devHref
                    ? `<a href="${esc(devHref)}" target="_blank" rel="noreferrer" title="查看该主体最新更新 App 的七麦同开发者应用">同开发者应用 ↗</a>`
                    : '<span style="color:var(--muted)">—</span>';
                  return `
                  <tr>
                    <td><span class="app-name">${esc(d.name)}</span>${d.note ? `<div class="app-sub">${esc(d.note)}</div>` : ''}</td>
                    <td><span class="mono">${esc(d.developer_id)}</span></td>
                    <td>${coverageBadge(d)}</td>
                    <td class="num">${num(d.summary.total_records)}</td>
                    <td class="num">${num(d.summary.unique_apps)}</td>
                    <td class="num"><span class="badge on">${num(d.summary.on_shelf)}</span></td>
                    <td class="num"><span class="badge off">${num(d.summary.off_shelf)}</span></td>
                    <td>${devLinkHtml}</td>
                  </tr>`;
                }).join('')}
              </tbody>
            </table>
          </div>
        </div>
      </div>`;

    page.innerHTML = staleBox() + noticeBox() + dlNoteBox() + kpis + bars + devTable;
  }

  /* ============================ 主体明细 ============================ */
  function renderApps() {
    const page = $('#page-apps');
    if (!S.snap) { page.innerHTML = emptyBox('📭', '暂无数据', '请先采集。'); return; }

    const devs = S.snap.developers || [];
    const devOpts = isQimaiSource()
      ? devs.filter((d) => (d.apps && d.apps.length) || d.coverage === 'ok')
      : devs;
    const devOptAll = isQimaiSource() && devOpts.length !== devs.length
      ? `全部已采主体（${devOpts.length}）`
      : `全部主体（${devOpts.length}）`;
    const markets = orderMarkets(allApps().map((a) => marketOf(a.market_id, a.market_name)));

    const head = `<div class="page-head">
      <h1>主体明细</h1>
      <span class="desc">同主体下每个 App 合并为一行展示全部渠道与状态，可按主体 / 渠道 / 状态筛选</span>
    </div>`;

    const toolbar = `<div class="toolbar">
      <select id="fDev">
        <option value="">${devOptAll}</option>
        ${devOpts.map((d) => `<option value="${esc(d.name)}" ${S.filter.dev === d.name ? 'selected' : ''}>${esc(d.name)}</option>`).join('')}
      </select>
      <select id="fMarket">
        <option value="">全部渠道</option>
        ${markets.map((m) => `<option value="${esc(m)}" ${S.filter.market === m ? 'selected' : ''}>${esc(m)}</option>`).join('')}
      </select>
      <select id="fStatus">
        <option value="">全部状态</option>
        <option value="2" ${S.filter.status === '2' ? 'selected' : ''}>在架</option>
        <option value="3" ${S.filter.status === '3' ? 'selected' : ''}>已下架</option>
      </select>
      <input type="search" id="fQ" placeholder="搜索 App 名 / 包名…" value="${esc(S.filter.q)}" style="width:220px">
      <button class="btn sm" id="fReset">重置</button>
      <span class="spacer"></span>
      <span class="count" id="appsCount"></span>
      <button class="btn sm" id="appsExport">导出 CSV</button>
    </div>`;

    page.innerHTML = head + noticeBox() + dlNoteBox() + `<div class="card">
      ${toolbar}
      <div class="enrich-tip" id="appsEnrichTip" style="display:none"></div>
      <div class="body tight"><div class="tbl-wrap"><table class="dt" id="appsTable">
        <thead><tr>
          ${sortTh('apps', 'name', 'App')}
          ${sortTh('apps', 'bundle_id', '包名')}
          ${sortTh('apps', 'market', '渠道分布')}
          ${sortTh('apps', 'status', '状态')}
          <th>分类</th>
          ${sortTh('apps', 'yesterday_download', '昨日下载', 'num')}
          ${sortTh('apps', 'download_7d', '近七日下载', 'num')}
          ${sortTh('apps', 'download_total', '总下载量', 'num')}
          ${sortTh('apps', 'last_release_time', '最后更新')}
          ${sortTh('apps', 'dev', '主体')}
        </tr></thead>
        <tbody id="appsBody"></tbody>
      </table></div>
      <div class="pager" id="appsPager"></div></div>
    </div>`;

    paintApps();
  }

  function groupedApps() {
    const isQm = S.source === 'qimai';
    const f = S.filter;
    const raw = allApps(f.dev ? [f.dev] : null);
    const groups = new Map();
    for (const a of raw) {
      const devName = a._dev || '';
      const key = `${devName}||${a.bundle_id || a.qimai_app_id || a.app_key || a.name || ''}`;
      let g = groups.get(key);
      if (!g) {
        g = {
          _grouped: true,
          name: a.name || '',
          bundle_id: a.bundle_id || '',
          logo: a.logo || '',
          size: a.size || '',
          version: a.version || '',
          genres: Array.isArray(a.genres) ? a.genres : [],
          qimai_app_id: a.qimai_app_id || '',
          app_key: a.app_key || '',
          app_id: a.app_id || '',
          source: 'qimai',
          _dev: devName,
          _devUrl: a._devUrl || '',
          _primaryOnShelf: a.status_id === 2,
          channels: [],
        };
        groups.set(key, g);
      }
      if (!g.logo && a.logo) g.logo = a.logo;
      if (!g.size && a.size) g.size = a.size;
      if (!g.version && a.version) g.version = a.version;
      if (!g.genres.length && Array.isArray(a.genres) && a.genres.length) g.genres = a.genres;
      if (!g.qimai_app_id && a.qimai_app_id) g.qimai_app_id = a.qimai_app_id;
      if (!g.app_key && a.app_key) g.app_key = a.app_key;
      if (!g._primaryOnShelf && a.status_id === 2) {
        g._primaryOnShelf = true;
        if (a.app_key) g.app_key = a.app_key;
        if (a.qimai_app_id) g.qimai_app_id = a.qimai_app_id;
        if (a.app_id) g.app_id = a.app_id;
        if (a.name) g.name = a.name;
      }
      g.channels.push(a);
    }

    const q = (f.q || '').trim().toLowerCase();
    const out = [];
    for (const g of groups.values()) {
      g.channels.sort((x, y) => {
        const nx = marketOf(x.market_id, x.market_name);
        const ny = marketOf(y.market_id, y.market_name);
        return marketRank(nx) - marketRank(ny) || String(nx).localeCompare(String(ny), 'zh-CN');
      });
      const matched = g.channels.filter((c) => {
        if (f.market && marketOf(c.market_id, c.market_name) !== f.market) return false;
        if (f.status && String(c.status_id) !== f.status) return false;
        return true;
      });
      if (!matched.length) continue;
      if (q) {
        const hit = String(g.name || '').toLowerCase().indexOf(q) >= 0
          || String(g.bundle_id || '').toLowerCase().indexOf(q) >= 0
          || String(g._dev || '').toLowerCase().indexOf(q) >= 0;
        if (!hit) continue;
      }

      const onCount = g.channels.filter((c) => c.status_id === 2).length;
      g.matchedChannels = matched;
      g.on_count = onCount;
      g.off_count = g.channels.length - onCount;
      g.status_id = onCount > 0 ? 2 : 3;
      g.status_name = onCount > 0 ? `在架 ${onCount}/${g.channels.length}` : `已下架 0/${g.channels.length}`;

      const dlScope = f.market ? matched : g.channels;
      const sumField = (field) => {
        let sum = 0;
        let has = false;
        for (const c of dlScope) {
          if (typeof c[field] === 'number' && Number.isFinite(c[field])) {
            sum += c[field];
            has = true;
          }
        }
        return has ? sum : null;
      };
      g.yesterday_download = sumField('yesterday_download');
      g.download_7d = sumField('download_7d');

      {
        let maxTot = null;
        let maxTotAt = '';
        for (const c of g.channels) {
          if (typeof c.download_total === 'number' && (maxTot === null || c.download_total > maxTot)) {
            maxTot = c.download_total;
            maxTotAt = c.download_total_at || '';
          }
        }
        g.download_total = maxTot;
        g.download_total_at = maxTotAt;
      }

      let maxRelTime = 0;
      let maxRelDate = '';
      const breakdown = [];
      const totBreakdown = [];
      for (const c of g.channels) {
        const rt = Number(c.last_release_time || 0);
        if (rt > maxRelTime) {
          maxRelTime = rt;
          maxRelDate = c.last_release_date || '';
        } else if (!maxRelDate && c.last_release_date) {
          maxRelDate = c.last_release_date;
        }
        const mName = marketOf(c.market_id, c.market_name);
        const stTxt = c.status_id === 2 ? '在架' : (c.status_name || '已下架');
        const yStr = typeof c.yesterday_download === 'number' ? num(c.yesterday_download) : '—';
        const d7Str = typeof c.download_7d === 'number' ? num(c.download_7d) : '—';
        breakdown.push(`${mName}(${stTxt}): 昨日 ${yStr} / 7日 ${d7Str}`);
        const dtStr = typeof c.download_total === 'number' ? num(c.download_total) : '—';
        totBreakdown.push(`${mName}(${stTxt}): 累计 ${dtStr}`);
      }
      g.last_release_time = maxRelTime;
      g.last_release_date = maxRelDate;
      g.dl_breakdown = breakdown.join('\n');
      g.dl_total_breakdown = totBreakdown.join('\n');
      out.push(g);
    }
    return sortList(out, 'apps', SORT_VAL);
  }

  function filteredApps() {
    return groupedApps();
  }

  /**
   * 取当前页切片；越界页码自动收敛回合法范围（筛选后条数变少时会被触发）。
   * 返回 { cur, pages, rows }。
   */
  function pageSlice(list, key) {
    const pages = Math.max(1, Math.ceil(list.length / PG_SIZE));
    const cur = Math.min(Math.max(1, S.page[key] || 1), pages);
    S.page[key] = cur;
    return { cur, pages, rows: list.slice((cur - 1) * PG_SIZE, cur * PG_SIZE) };
  }

  /**
   * 分页条。总页数 <= 1 时只显示统计文字。
   * 翻页按钮统一用 data-pg（页码容器名）+ data-pg-n（目标页），由事件委托处理，
   * 这样重画页体时不必重新绑定事件。
   */
  function pagerHtml(key, cur, pages, total) {
    const from = total ? (cur - 1) * PG_SIZE + 1 : 0;
    const to = Math.min(total, cur * PG_SIZE);
    const info = `<span class="pg-info">第 ${from}–${to} 条 / 共 ${total} 条` +
      (pages > 1 ? ` · ${pages} 页` : '') + '</span>';
    if (pages <= 1) return info;

    // 页码窗口：当前页前后各 2 页，首末页始终可达，中间断层用 …
    const nums = [];
    const push = (n) => { if (n >= 1 && n <= pages && nums.indexOf(n) < 0) nums.push(n); };
    push(1);
    for (let n = cur - 2; n <= cur + 2; n++) push(n);
    push(pages);
    nums.sort((a, b) => a - b);

    let seq = '';
    let prev = 0;
    for (const n of nums) {
      if (n - prev > 1) seq += '<span class="pg-gap">…</span>';
      seq += `<button class="btn sm pg-n${n === cur ? ' on' : ''}" data-pg="${key}" data-pg-n="${n}">${n}</button>`;
      prev = n;
    }
    return info + '<span class="pg-btns">' +
      `<button class="btn sm" data-pg="${key}" data-pg-n="${cur - 1}"${cur <= 1 ? ' disabled' : ''}>‹ 上一页</button>` +
      seq +
      `<button class="btn sm" data-pg="${key}" data-pg-n="${cur + 1}"${cur >= pages ? ' disabled' : ''}>下一页 ›</button>` +
      '</span>';
  }

  function paintApps() {
    const srcLabel = '七麦';
    const list = filteredApps();
    const body = $('#appsBody');
    if (!body) return;
    const chTotal = list.reduce((n, g) => n + ((g.channels && g.channels.length) || 0), 0);
    $('#appsCount').textContent = `命中 ${list.length} 款 App（共 ${chTotal} 条渠道记录）`;

    // 补全失败时给一条明确提示，避免用户把「—」当成产品本身没数据
    const en = S.snap && S.snap.enrich;
    const tip = $('#appsEnrichTip');
    if (tip) {
      if (en && !en.ok) {
        tip.style.display = 'block';
        tip.innerHTML = '本次未取到「昨日下载 / 近七日下载」（' +
          esc(en.err || '下载量接口未返回数据') + '）。图标与下载量由补全步骤单独抓取，' +
          '失败不影响主体与渠道数据。';
      } else { tip.style.display = 'none'; }
    }

    const { cur, pages, rows } = pageSlice(list, 'apps');
    const hasChFilter = !!(S.filter.market || S.filter.status);

    body.innerHTML = rows.length ? rows.map((a) => {
      const u = appUrlOf(a);
      const matchSet = new Set(a.matchedChannels || []);
      const pills = (a.channels || []).map((c) => {
        const chName = marketOf(c.market_id, c.market_name);
        const isOn = c.status_id === 2;
        const isMatch = hasChFilter && matchSet.has(c);
        const dl7 = typeof c.download_7d === 'number' ? c.download_7d : null;
        const ydl = typeof c.yesterday_download === 'number' ? c.yesterday_download : null;
        const tipTxt = [
          `${chName} · ${isOn ? '在架' : (c.status_name || '已下架')}`,
          c.version ? `版本 ${c.version}` : '',
          c.last_release_date ? `更新 ${c.last_release_date}` : '',
          ydl !== null ? `昨日 ${num(ydl)}` : '昨日 —',
          dl7 !== null ? `7日 ${num(dl7)}` : '7日 —',
        ].filter(Boolean).join(' · ');
        const inner = `<i class="dot"></i>${esc(chName)}<b>${isOn ? '在架' : '下架'}</b>${isOn && dl7 !== null ? `<span class="qm-ch-dl">${num(dl7)}</span>` : ''}`;
        return `<span class="qm-ch-pill ${isOn ? 'on' : 'off'}${isMatch ? ' is-match' : ''}" title="${esc(tipTxt)}">${inner}</span>`;
      }).join('');
      const stBadge = a.on_count > 0
        ? `<span class="badge on">在架 ${a.on_count}/${a.channels.length}</span>`
        : `<span class="badge off">已下架 0/${a.channels.length}</span>`;
      const subMeta = [a.version ? 'v' + a.version : '', fmtSize(a.size)].filter(Boolean).join(' · ');
      const totalHtml = totalCell(a);
      const rowQmAid = a.qimai_app_id || (((a.channels || []).find((c) => c && c.qimai_app_id)) || {}).qimai_app_id || '';
      const devHref = qimaiSamePubUrl(rowQmAid);
      const devTitle = '在七麦查看当前 App 的同开发者应用';
      return `
      <tr>
        <td><div class="app-cell">${thumb(a)}
          <div><span class="app-name">${esc(a.name)}</span>${
            u ? ` <a class="ext" href="${esc(u)}" target="_blank" rel="noreferrer" title="在${srcLabel}数据查看该 App 详情">↗</a>` : ''
          }${subMeta ? `<div class="app-sub">${esc(subMeta)}</div>` : ''}</div>
        </div></td>
        <td><span class="mono">${esc(a.bundle_id || '—')}</span></td>
        <td><div class="qm-ch-list">${pills}</div></td>
        <td class="nowrap">${stBadge}</td>
        <td class="nowrap">${esc((a.genres || []).join(' / ') || '—')}</td>
        <td class="num" title="${esc(a.dl_breakdown || '')}">${fmtNum(a.yesterday_download)}</td>
        <td class="num" title="${esc(a.dl_breakdown || '')}">${fmtNum(a.download_7d)}</td>
        <td class="num">${totalHtml}</td>
        <td class="nowrap">${fmtDate(a.last_release_date)}</td>
        <td>${devHref
          ? `<a class="dev-link" href="${esc(devHref)}" target="_blank" rel="noreferrer" title="${esc(devTitle)}">${esc(a._dev)} ↗</a>`
          : `<span style="color:var(--muted)">${esc(a._dev)}</span>`}</td>
      </tr>`;
    }).join('') : `<tr><td colspan="10"><div class="empty">没有符合条件的记录</div></td></tr>`;

    const pager = $('#appsPager');
    if (pager) pager.innerHTML = pagerHtml('apps', cur, pages, list.length);
  }

  function exportCsv() {
    const list = filteredApps();
    if (!list.length) return toast('没有可导出的记录', 'err');
    const head = ['App名称', '包名', '在架渠道', '下架渠道', '渠道状态明细', '分类', '版本', '昨日下载(汇总)', '近七日下载(汇总)', '总下载量', '最后更新', '主体', 'AppID'];
    const rows = list.map((a) => {
      const onCh = (a.channels || []).filter((c) => c.status_id === 2).map((c) => marketOf(c.market_id, c.market_name)).join('、');
      const offCh = (a.channels || []).filter((c) => c.status_id !== 2).map((c) => marketOf(c.market_id, c.market_name)).join('、');
      return [
        a.name, a.bundle_id, onCh, offCh,
        (a.dl_breakdown || '').replace(/\n/g, ' ; '),
        (a.genres || []).join('/'), a.version || '',
        a.yesterday_download == null ? '' : a.yesterday_download,
        a.download_7d == null ? '' : a.download_7d,
        a.download_total == null ? '' : a.download_total,
        a.last_release_date, a._dev, a.qimai_app_id || a.app_id,
      ];
    });
    const csv = [head].concat(rows)
      .map((r) => r.map((c) => `"${String(c == null ? '' : c).replace(/"/g, '""')}"`).join(',')).join('\r\n');
    const blob = new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `竞品监控_${S.source}_${S.snap.date}_明细.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
    toast(`已导出 ${list.length} 款 App`, 'ok');
  }

  /* ============================ 项目对比（下载量折线图） ============================
   *
   * 「项目」= 一组待对比的目标包名。与监控清单（按公司主体订阅）是两个维度：
   *   监控清单解决「我关注的公司上了什么新包」，
   *   项目对比解决「我这条赛道上几个包谁涨谁跌」。
   *
   * 数据源：快照里每条 App 记录的 download_trend / download_days
   * 趋势数据由七麦采集脚本落库。
   * 图表：手写 SVG，不引第三方库（整个项目零外部依赖，断网/内网也能跑）。
   */

  const CHART_COLORS = [
    '#2563eb', '#dc2626', '#16a34a', '#d97706', '#7c3aed', '#0891b2',
    '#db2777', '#65a30d', '#ea580c', '#0f766e', '#4f46e5', '#b45309',
  ];

  /** 取一条记录的下载趋势；缺 download_trend 时退回 download_trend7（旧快照） */
  function trendOf(app) {
    // 首屏快照已剥掉趋势字段（省带宽），数据改由 /api/trends 按需加载；两条路径都要兼容
    let src = app;
    if (!Array.isArray(app.download_trend) && !Array.isArray(app.download_trend7) && S.trends) {
      const t = S.trends[app.bundle_id + '@' + app.market_id];
      if (t) src = { download_trend: t.t, download_trend7: t.t7, download_days: t.d };
    }
    const tr = Array.isArray(src.download_trend) && src.download_trend.length
      ? src.download_trend
      : (Array.isArray(src.download_trend7) ? src.download_trend7 : []);
    if (!tr.length) return null;
    let days = Array.isArray(src.download_days) ? src.download_days.slice(-tr.length) : [];
    if (days.length !== tr.length) {
      days = tr.map((p) => new Date(Number(p[0]) * 1000 + 8 * 3600 * 1000).toISOString().slice(0, 10));
    }
    return { days, vals: tr.map((p) => Number(p[1]) || 0) };
  }

  /** 趋势点数（用于在同一 bundle×渠道 的重复记录里挑最长的那条曲线） */
  function trendLen(x) {
    const t = S.trends && S.trends[x.bundle_id + '@' + x.market_id];
    if (t && Array.isArray(t.t) && t.t.length) return t.t.length;
    if (t && Array.isArray(t.t7)) return t.t7.length;
    return (x.download_trend || []).length || (x.download_trend7 || []).length;
  }

  /** 按需拉取下载趋势（项目对比页用）。加载完成后回调重画。 */
  let trendsPending = null;
  let trendsSnapshot = null;
  function loadTrends() {
    if (S.trends) return Promise.resolve();
    if (trendsPending && trendsSnapshot === S.snap) return trendsPending;
    const snap = S.snap;
    trendsSnapshot = snap;
    S.trendsLoading = true;
    const date = (S.snap && S.snap.date) || (S.meta && S.meta.dates.slice(-1)[0]) || '';
    const qs = [];
    if (date) qs.push('date=' + encodeURIComponent(date));
    qs.push('source=' + encodeURIComponent(S.source));
    trendsPending = api('/api/trends?' + qs.join('&'))
      .then((d) => { if (S.snap === snap) S.trends = (d && d.trends) || {}; })
      .catch(() => { if (S.snap === snap) S.trends = {}; })
      .finally(() => { if (trendsSnapshot === snap) { S.trendsLoading = false; trendsPending = null; } });
    return trendsPending;
  }

  /** 当前选中的项目（未选或已删除时退回第一个） */
  function currentProject() {
    const ps = (S.meta && S.meta.projects) || [];
    if (!ps.length) return null;
    let p = ps.filter((x) => x.id === S.proj.cur)[0];
    if (!p) { p = ps[0]; S.proj.cur = p.id; }
    return p;
  }

  /**
   * 把项目的「目标包名」解析成可比对的曲线集合。
   * 匹配优先级：包名精确 → App 名精确 → 包名/App 名包含。
   * 未匹配上的 token 单独返回，界面上要显式提示 —— 否则用户会以为图是空的。
   */
  function projectSeries(proj) {
    const apps = allApps();
    // 同一 bundle×渠道 理论上只有一条，防御性地保留趋势更长的那条
    const best = new Map();
    apps.forEach((a) => {
      if (!a.bundle_id) return;
      const k = a.bundle_id + '@' + a.market_id;
      const cur = best.get(k);
      if (!cur || trendLen(a) > trendLen(cur)) best.set(k, a);
    });

    const low = (v) => String(v || '').toLowerCase();
    const picked = new Map();
    const unmatched = [];
    for (const tok of proj.packages || []) {
      const t = String(tok).trim().toLowerCase();
      if (!t) continue;
      let hits = apps.filter((a) => low(a.bundle_id) === t);
      if (!hits.length) hits = apps.filter((a) => low(a.name) === t);
      if (!hits.length) {
        hits = apps.filter((a) => low(a.bundle_id).indexOf(t) >= 0 || low(a.name).indexOf(t) >= 0);
      }
      if (!hits.length) { unmatched.push(tok); continue; }
      for (const a of hits) {
        const k = a.bundle_id + '@' + a.market_id;
        if (!picked.has(k)) picked.set(k, { token: tok, app: best.get(k) || a });
      }
    }

    const series = [];
    const pending = [];
    for (const v of picked.values()) {
      const tr = trendOf(v.app);
      if (!tr) {
        // 包匹配上了，但这条记录还没有趋势数据（快照还没补全 / 该渠道这条没落库）。
        // ⚠️ 必须与「没匹配到包」分开提示：不然用户看到空图会以为功能坏了，
        //    与「检测失败」不等于「结论是否定」是同一条原则。
        pending.push({
          token: v.token,
          name: v.app.name,
          bundle_id: v.app.bundle_id,
          market_name: v.app.market_name,
          status_id: v.app.status_id,
        });
        continue;
      }
      const cov = marketStat(v.app.market_name);
      series.push({
        key: v.app.bundle_id + '@' + v.app.market_id,
        token: v.token,
        bundle_id: v.app.bundle_id,
        market_id: v.app.market_id,
        market_name: v.app.market_name,
        name: v.app.name,
        status_id: v.app.status_id,
        app: v.app,
        days: tr.days,
        vals: tr.vals,
        total: tr.vals.reduce((s, x) => s + x, 0),
        // 该渠道未覆盖下载量（如百度/华为）→ 曲线是假的平坦 0，必须弱化并标注，
        // 否则图上会出现一条贴着 X 轴的线，看起来像「这个包没人下」
        warn: !!(cov && cov.no_download_coverage),
        capped: !!(cov && cov.capped),
      });
    }
    // 总量大的排前面：颜色、图例顺序都跟着走，最重要的线最显眼
    series.sort((a, b) => b.total - a.total);
    return { series, unmatched, pending, totalSeries: series.length };
  }

  /** 轴刻度取整：1 / 2 / 5 / 10 × 10^n */
  function niceStep(raw) {
    const v = Math.abs(raw) || 1;
    const p = Math.pow(10, Math.floor(Math.log10(v)));
    const n = v / p;
    const m = n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10;
    return m * p;
  }

  /** 千分位缩写，避免 Y 轴标签过长 */
  const shortNum = (n) => {
    const v = Number(n) || 0;
    if (Math.abs(v) >= 1e8) return (v / 1e8).toFixed(1) + '亿';
    if (Math.abs(v) >= 1e4) return (v / 1e4).toFixed(v >= 1e5 ? 0 : 1) + '万';
    return String(Math.round(v));
  };

  const fmtSigned = (n) => (n > 0 ? '+' : '') + num(n);

  /**
   * 画折线图。
   * 用「容器实测宽度」当 viewBox 宽度，保证缩放系数恒为 1 ——
   * 这样鼠标坐标可以直接映射到数据点，不用再做 preserveAspectRatio 的换算。
   */
  function buildChart(series) {
    const wrap = $('#projChart');
    if (!wrap) return '';
    const W = Math.max(480, Math.round(wrap.clientWidth || 900));
    const H = 340;
    const PL = 68, PR = 20, PT = 20, PB = 42;
    const plotW = W - PL - PR;
    const plotH = H - PT - PB;

    // 公共日期轴（各条线的日期来自同一接口窗口，正常情况下完全一致）
    const daySet = new Set();
    series.forEach((s) => s.days.forEach((d) => daySet.add(d)));
    const days = [...daySet].sort();
    if (!days.length) {
      // 趋势改为按需加载后，第一次进本页会有一小段空窗期 —— 必须与「真的没有趋势数据」区分开
      if (!S.trends) return '<div class="empty">⏳ 正在加载下载趋势…</div>';
      return '<div class="empty">这些包没有可用的下载趋势数据</div>';
    }
    const idx = new Map(days.map((d, i) => [d, i]));

    const maxV = Math.max(1, ...series.reduce((a, s) => a.concat(s.vals), []));
    const step = niceStep(maxV / 4);
    const yMax = Math.max(step, Math.ceil(maxV / step) * step);

    const X = (i) => PL + (days.length > 1 ? (i / (days.length - 1)) * plotW : plotW / 2);
    const Y = (v) => PT + (1 - v / yMax) * plotH;

    // ---- 横向网格与 Y 轴刻度 ----
    const ticks = [];
    for (let v = 0; v <= yMax + 1e-9; v += step) ticks.push(v);
    const grid = ticks.map((v) => {
      const y = Y(v);
      return `<line class="c-grid" x1="${PL}" y1="${y.toFixed(1)}" x2="${W - PR}" y2="${y.toFixed(1)}"/>` +
        `<text class="c-ytick" x="${PL - 10}" y="${(y + 4).toFixed(1)}" text-anchor="end">${shortNum(v)}</text>`;
    }).join('');

    // ---- X 轴日期标签：最多 8 个，等距抽取 ----
    const maxLabels = Math.min(8, days.length);
    const stride = Math.max(1, Math.ceil(days.length / maxLabels));
    const xlab = days.map((d, i) => {
      if (i % stride !== 0 && i !== days.length - 1) return '';
      const anchor = i === 0 ? 'start' : (i === days.length - 1 ? 'end' : 'middle');
      return `<text class="c-xtick" x="${X(i).toFixed(1)}" y="${H - PB + 20}" text-anchor="${anchor}">${esc(d.slice(5))}</text>`;
    }).join('');

    // ---- 曲线 ----
    // 渠道未覆盖的曲线画成虚线并降透明度：平贴 X 轴的 0 不是真实下跌，不能和真线同权重
    const lines = series.map((s, i) => {
      const color = CHART_COLORS[i % CHART_COLORS.length];
      s.color = color;
      const pts = s.days.map((d, j) => {
        const gi = idx.get(d);
        return gi === undefined ? null : [X(gi), Y(s.vals[j])];
      }).filter(Boolean);
      if (!pts.length) return '';
      const path = pts.map((p, k) => `${k ? 'L' : 'M'}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join('');
      const dots = pts.map((p, k) =>
        `<circle class="c-dot" cx="${p[0].toFixed(1)}" cy="${p[1].toFixed(1)}" r="2.6" style="fill:${color}"/>`).join('');
      const style = `stroke:${color}` + (s.warn ? ';stroke-dasharray:4 3;opacity:.45' : '');
      return `<path class="c-line" d="${path}" style="${style}"/>${dots}`;
    }).join('');

    return `<svg id="projSvg" class="chart" width="100%" height="${H}" viewBox="0 0 ${W} ${H}">
      ${grid}
      ${xlab}
      <line class="c-axis" x1="${PL}" y1="${PT}" x2="${PL}" y2="${H - PB}"/>
      <line class="c-axis" x1="${PL}" y1="${H - PB}" x2="${W - PR}" y2="${H - PB}"/>
      ${lines}
      <g id="chCross" style="display:none">
        <line class="c-cross" y1="${PT}" y2="${H - PB}"/>
      </g>
      <rect id="chHit" x="${PL}" y="${PT}" width="${plotW}" height="${plotH}" fill="transparent" style="cursor:crosshair"/>
    </svg>`;
  }

  /** 只在第一次进入项目页时绑定一次图表交互（页面重绘不会重复绑定） */
  function bindChartHover() {
    const wrap = $('#projChart');
    const svg = $('#projSvg');
    if (!wrap || !svg || svg.dataset.bound === '1') return;
    svg.dataset.bound = '1';

    const geo = S.chartGeo;
    if (!geo) return;
    const tip = document.createElement('div');
    tip.className = 'chart-tip';
    tip.hidden = true;
    wrap.appendChild(tip);

    const cross = svg.querySelector('#chCross');
    const line = cross ? cross.querySelector('line') : null;
    const move = (e) => {
      const r = svg.getBoundingClientRect();
      const x = e.clientX - r.left;
      if (x < geo.PL || x > geo.PL + geo.plotW) { tip.hidden = true; if (cross) cross.style.display = 'none'; return; }
      // 找最近的日期点
      let best = 0, bestD = Infinity;
      geo.xs.forEach((px, i) => { const d = Math.abs(px - x); if (d < bestD) { bestD = d; best = i; } });
      const day = geo.days[best];
      const rows = geo.series
        .map((s) => {
          const j = s.days.indexOf(day);
          return j < 0 ? null : `<div class="tp-row"><i style="background:${s.color}"></i><span class="tp-n">${esc(s.name)}<em>${esc(s.market_name)}</em></span><b>${num(s.vals[j])}</b></div>`;
        })
        .filter(Boolean).join('');
      tip.innerHTML = `<div class="tp-hd">${esc(day)}</div>${rows || '<div class="tp-none">该日无数据</div>'}`;
      tip.hidden = false;
      const tw = tip.offsetWidth || 200;
      const px = geo.xs[best];
      tip.style.left = Math.min(Math.max(8, px + 14), Math.max(8, r.width - tw - 8)) + 'px';
      tip.style.top = '12px';
      if (line && cross) {
        cross.style.display = '';
        line.setAttribute('x1', px.toFixed(1));
        line.setAttribute('x2', px.toFixed(1));
      }
    };
    svg.addEventListener('mousemove', move);
    svg.addEventListener('mouseleave', () => { tip.hidden = true; if (cross) cross.style.display = 'none'; });
  }

  /**
   * 项目表格里单条曲线的「最新值」。
   * 与明细页共用同一套口径：渠道未覆盖 → —；渠道有封顶截断 → ≥10,000。
   * 不这么做的话，百度/华为那几条恒为 0 的线会被读成「这个包没人下」。
   */
  function seriesLatestCell(s) {
    const v = s.vals[s.vals.length - 1];
    const cov = marketStat(s.market_name);
    if (cov && cov.no_download_coverage) {
      const r = Math.round((cov.zero_rate || 0) * 100);
      return `<span class="dl-na" title="${esc(`${srcShort()}数据未覆盖「${s.market_name}」渠道的下载量（该渠道 ${r}% 记录为 0），此值不是真实下载量`)}">—</span>`;
    }
    if (cov && cov.capped && v >= 10000) {
      return `<span class="dl-cap" title="该渠道存在 10000 上限截断，此值为封顶值">≥${num(v)}</span>`;
    }
    return num(v);
  }

  /**
   * 取某条曲线最近 7 日 / 前 7 日的合计，用于「较前 7 日」升降标记。
   *
   * ⚠️ 两件事必须分开：**近 7 日是多少** 和 **能不能算出环比**。
   * 早期版本在趋势窗口不足 14 天时直接返回 null，导致「近 7 日」也显示成「—」——
   * 把「算不出环比」误报成「没有数据」。现在 cur 恒可算，delta 单独用 null 表示「窗口不足」。
   */
  function weekDelta(s) {
    const n = s.vals.length;
    if (!n) return { cur: 0, prev: null, delta: null };
    const w = Math.min(7, n);
    const cur = s.vals.slice(-w).reduce((a, b) => a + b, 0);
    const prevArr = s.vals.slice(Math.max(0, n - 14), n - w);
    if (!prevArr.length) return { cur, prev: null, delta: null };
    const prev = prevArr.reduce((a, b) => a + b, 0);
    return { cur, prev, delta: cur - prev };
  }

  /* ---- 项目编辑器（新建 / 编辑） ---- */
  function projEditor() {
    const d = S.proj.draft || { name: '', packages: [], markets: [], note: '' };
    const isNew = !d.id;
    const allMarkets = orderMarkets(marketList().map((m) => m.name).concat(allApps().map((a) => a.market_name)));
    return `<div class="card">
      <header><h3>${isNew ? '新建项目' : '编辑项目'}</h3>
        <span class="sub">目标包名每行一个，支持包名或 App 名片段</span>
        <span class="right"><button class="btn sm" id="pjCancel">取消</button></span>
      </header>
      <div class="body">
        <div class="row">
          <div class="field grow">
            <label>项目名称</label>
            <input type="text" id="pjName" value="${esc(d.name || '')}" placeholder="例如：水印相机赛道" style="max-width:320px">
          </div>
        </div>
        <div class="field" style="margin-top:12px">
          <label>目标包名（每行一个）</label>
          <textarea id="pjPkgs" rows="6" spellcheck="false" placeholder="com.xishen.syxjdkqi&#10;com.jyrj.syxjsjdw&#10;也可以直接写 App 名片段，例如：水印相机时间地点">${esc((d.packages || []).join('\n'))}</textarea>
        </div>
        <div class="field" style="margin-top:12px">
          <label>限制渠道（不勾选 = 全部渠道，图上按「包 × 渠道」各画一条线）</label>
          <div class="chk-row">
            ${allMarkets.map((m) => `<label class="chk"><input type="checkbox" class="pjMk" value="${esc(m)}" ${(d.markets || []).indexOf(m) >= 0 ? 'checked' : ''}>${esc(m)}</label>`).join('')}
          </div>
        </div>
        <div class="field" style="margin-top:12px">
          <label>备注（可选）</label>
          <input type="text" id="pjNote" value="${esc(d.note || '')}" placeholder="例如：对照我自己的包，看竞品涨势" style="max-width:420px">
        </div>
        <div class="row" style="margin-top:14px">
          <button class="btn primary" id="pjSave">${isNew ? '创建项目' : '保存修改'}</button>
          <span class="hint-line" style="margin:0">
            同一个包在不同应用商店会被${srcShort()}分配不同的标识与<strong>不同的 App 名</strong>，
            因此用包名匹配最准（包名是同一产品的事实主键，App 名各家会改）。
          </span>
        </div>
      </div>
    </div>`;
  }

  function renderProjects() {
    const page = $('#page-projects');
    if (!S.snap) { page.innerHTML = emptyBox('📭', '暂无数据', '请先采集。'); return; }
    const projects = (S.meta && S.meta.projects) || [];

    const head = `<div class="page-head">
      <h1>项目对比</h1>
      <span class="desc">把同一赛道的包放进一个项目，一张折线图看下载量走势</span>
      <span class="right ro-hide">
        <button class="btn sm primary" id="pjNew">＋ 新建项目</button>
      </span>
    </div>`;

    if (S.proj.editing) { page.innerHTML = head + projEditor(); bindProjEditor(); return; }

    if (!projects.length) {
      page.innerHTML = head + `<div class="card"><div class="body"><div class="empty">
        <div class="big">${ic('chart')}</div><b>还没有项目</b>
        <div style="margin-top:6px">点右上角「新建项目」，把要盯的竞品包名一行一个贴进去，即可生成下载量对比折线图。</div>
      </div></div></div>`;
      return;
    }

    const proj = currentProject();
    const { series, unmatched, pending } = projectSeries(proj);

    // 渠道筛选（项目里显式限定 或 手动筛选，取交集）
    const marketsInSeries = orderMarkets(series.map((s) => s.market_name));
    let view = series.filter((s) => !proj.markets || !proj.markets.length || proj.markets.indexOf(s.market_name) >= 0);
    if (S.proj.market) view = view.filter((s) => s.market_name === S.proj.market);
    view = view.filter((s) => !S.proj.hidden[s.key]);
    // 颜色必须在画图例之前定好 —— 图例与 SVG 用的是同一份 view，顺序一致，颜色才对得上
    view.forEach((s, i) => { s.color = CHART_COLORS[i % CHART_COLORS.length]; });
    // 渠道未覆盖的曲线（恒为 0）单独记下来，图例、曲线样式、说明文案都要用
    const warnNames = Array.from(new Set(view.filter((s) => s.warn).map((s) => s.market_name)));

    const allDays = Array.from(new Set(series.reduce((a, s) => a.concat(s.days), []))).sort();
    const span = allDays.length ? `${allDays[0]} ~ ${allDays[allDays.length - 1]}（${allDays.length} 天）` : '无';

    const picker = `<div class="card">
      <div class="toolbar">
        <span class="count">项目</span>
        <select id="pjPick">
          ${projects.map((p) => `<option value="${esc(p.id)}" ${p.id === proj.id ? 'selected' : ''}>${esc(p.name)}（${(p.packages || []).length} 个目标）</option>`).join('')}
        </select>
        <span class="spacer"></span>
        <span class="count">曲线上限 ${series.length} 条 · 时间跨度 ${esc(span)}</span>
        <span class="ro-hide">
          <button class="btn sm" id="pjEdit">编辑</button>
          <button class="btn sm danger" id="pjDel">删除项目</button>
        </span>
      </div>
    </div>`;

    // 说明：趋势数据来自七麦接口最近一次采集
    const trendNote = `<div class="hint-line proj-note">
      最近 ${allDays.length || 'N'} 天趋势${warnNames.length ? ` · <b>${warnNames.map((n) => esc(n)).join(' · ')}</b> 无下载量数据，曲线不可比` : ''}
    </div>`;

    const unmatchedNote = unmatched.length ? `<div class="notice open dl-warn">
      <div class="notice-hd"><span class="notice-title">${ic('alert')}${unmatched.length} 个目标没匹配到包</span>
      <span class="notice-sum">${unmatched.map((u) => esc(u)).join(' · ')}</span></div>
      <ul class="notice-list"><li>这些字符串在当前快照的 ${num(allApps().length)} 条记录里找不到对应的包名或 App 名。</li>
      <li>常见原因：包名拼写不同、该包不属于任何监控主体（本工具只统计监控清单里主体名下的 App）。</li>
      <li>建议点「编辑」换成包名精确匹配；或先去「监控清单」把该包所属公司加进来再采集。</li></ul>
    </div>` : '';

    const covered = view.length;
    // 「匹配上了但没趋势数据」必须显式告知，且说清怎么解决 —— 与「没匹配到」是两回事。
    // ⚠️ 还要再分一层：已下架记录的补全脚本默认跳过，**永远不会**有趋势，
    //    混进「等待中」会让用户一直等一个不会发生的结果。
    const pendOnline = pending.filter((p) => p.status_id === 2);
    const pendOffline = pending.filter((p) => p.status_id !== 2);
    const pendTitle = pendOnline.length
      ? `${ic('info')}${pendOnline.length} 个目标已匹配到在架包，但还没有趋势数据`
      : `${ic('info')}${pendOffline.length} 个目标只匹配到已下架记录，没有趋势数据`;
    const pendingNote = pending.length ? `<div class="notice open">
      <div class="notice-hd"><span class="notice-title">${pendTitle}</span>
      <span class="notice-sum">${pending.slice(0, 5).map((p) => esc(p.name + ' / ' + p.market_name + (p.status_id === 2 ? '' : '（已下架）'))).join(' · ')}${pending.length > 5 ? ' 等' : ''}</span></div>
      <ul class="notice-list">
      ${pendOnline.length ? `<li>在架记录没有趋势，通常是<b>这次采集的「补全」步骤还没跑到这一条</b>（全量约 1.2 万条，耗时较长）。
      趋势来自 <code>download_trends</code> 字段，等补全跑完或重新采集后即可出现。</li>` : ''}
      ${pendOffline.length ? `<li><b>${pendOffline.length} 个是已下架记录</b>（状态列会标注）。补全脚本默认只补在架，
      所以这些不会再出现趋势；<b>这是预期行为，不用等</b>。若该包在其他渠道在架，会单独成一条曲线。</li>` : ''}
      <li>若长期为空，检查该渠道是否属于「${srcShort()}不提供下载量」的渠道（百度 / 华为 / 360），
      这类渠道该字段恒为空，不是故障。</li></ul>
    </div>` : '';
    const legend = view.length ? `<div class="legend legend-clk">
      ${view.map((s) => `<button type="button" class="lg-item${s.warn ? ' lg-warn' : ''}${S.proj.hidden[s.key] ? ' off' : ''}" aria-pressed="${!S.proj.hidden[s.key]}" data-lg="${esc(s.key)}" title="${esc(s.warn
        ? `${srcShort()}未覆盖「${s.market_name}」渠道的下载量，这条线不可用于判断涨跌 —— 点击可隐藏`
        : '点击隐藏这条线')}">
        <i style="background:${s.color}${s.warn ? ';opacity:.45' : ''}"></i>${esc(s.name)}<em>${esc(s.market_name)}</em>${s.warn ? '<b class="lg-flag">!</b>' : ''}</button>`).join('')}
    </div>` : '';

    // 被隐藏的曲线给一条回来的通道，否则用户会以为数据丢了
    const hiddenKeys = Object.keys(S.proj.hidden).filter((k) => S.proj.hidden[k]);
    const hiddenBar = hiddenKeys.length ? `<div class="hint-line">已隐藏 ${hiddenKeys.length} 条曲线
      <button class="btn sm" id="pjShowAll" style="margin-left:8px">全部显示</button></div>` : '';

    const table = `<div class="tbl-wrap"><table class="dt">
      <thead><tr>
        <th>包名</th><th>App 名</th><th>渠道</th><th class="num">最新日</th>
        <th class="num">最新值</th><th class="num">近 7 日</th><th class="num">较前 7 日</th>
        <th class="num">区间合计</th><th>状态</th>
      </tr></thead>
      <tbody>${view.map((s) => {
        const lastDay = s.days[s.days.length - 1] || '—';
        const wd = weekDelta(s);
        // 「算不出环比」与「没有数据」必须分开表达：窗口不足时明说原因，不要给一个「—」了事
        const cell = wd.delta !== null
          ? `<span class="dl-${wd.delta > 0 ? 'up' : wd.delta < 0 ? 'down' : 'flat'}">${fmtSigned(wd.delta)}</span>
             <em class="delta-sub">${num(wd.prev)} → ${num(wd.cur)}</em>`
          : '<span class="dl-na" title="趋势窗口不足 14 天，无法给出前 7 日对比（接口一次只回 15~16 天，新包会更短）">窗口不足</span>';
        return `<tr>
          <td><span class="mono">${esc(s.bundle_id)}</span></td>
          <td><span class="app-name">${esc(s.name)}</span></td>
          <td><span class="market m${s.market_id}">${esc(s.market_name)}</span></td>
          <td class="num" style="color:var(--muted)">${esc(lastDay.slice(5))}</td>
          <td class="num">${seriesLatestCell(s)}</td>
          <td class="num">${s.warn ? '—' : '<b>' + num(wd.cur) + '</b>'}</td>
          <td class="num">${cell}</td>
          <td class="num">${s.warn ? '—' : num(s.total)}</td>
          <td>${s.status_id === 2 ? '<span class="badge on">在架</span>' : '<span class="badge off">已下架</span>'}</td>
        </tr>`;
      }).join('') || `<tr><td colspan="9"><div class="empty">当前筛选下没有可画的曲线</div></td></tr>`}</tbody>
    </table></div>`;

    const chartCard = `<div class="card">
      <header><h3>下载量走势</h3>
        <span class="sub">${esc(proj.name)} · 每条线 = 一个「包 × 渠道」</span>
        <span class="right">
          <select id="pjMarket"><option value="">全部渠道</option>
            ${marketsInSeries.map((m) => `<option value="${esc(m)}" ${S.proj.market === m ? 'selected' : ''}>${esc(m)}</option>`).join('')}
          </select>
        </span>
      </header>
      <div class="body">
        ${legend}
        <div class="chart-wrap" id="projChart"></div>
        ${hiddenBar}
        ${trendNote}
      </div>
    </div>`;

    page.innerHTML = head + picker + unmatchedNote + pendingNote + chartCard + `<div class="card">
      <header><h3>数据明细</h3><span class="sub">${covered} 条曲线 · 按区间合计降序</span></header>
      <div class="body tight">${table}</div>
    </div>`;

    // ⚠️ 折线图必须**先落 DOM 再画**：
    // buildChart 用 `#projChart` 的实测宽度当 viewBox 宽度（这样缩放系数恒为 1，
    // 鼠标坐标才能直接映射回数据点）。若在 innerHTML 之前调用，容器还不存在，
    // 拿到 0 宽度，图会整块画不出来。
    const chartHost = $('#projChart');
    if (chartHost) {
      // 空图的四种原因要分开说，否则用户只能看到一个「没数据」，不知道该修哪儿
      let emptyMsg = '当前筛选下没有可画的曲线';
      if (!covered && pendOnline.length) emptyMsg = '已匹配到在架包，但趋势数据还没补上 —— 见上方提示（通常是补全还没跑完）';
      else if (!covered && pendOffline.length) emptyMsg = '只匹配到已下架记录，没有趋势数据（补全默认跳过已下架，这是预期行为）';
      else if (!covered && unmatched.length) emptyMsg = '目标包名都没匹配到，请点「编辑」核对包名';
      else if (!covered && series.length) emptyMsg = '曲线都在当前筛选条件之外（试试把渠道切回「全部渠道」，或点「全部显示」）';
      chartHost.innerHTML = covered ? buildChart(view) : `<div class="empty">${esc(emptyMsg)}</div>`;
    }

    // 图表几何：供 hover 交互把鼠标坐标映射回数据点
    const svg = $('#projSvg');
    if (svg && view.length) {
      const W = Number(svg.getAttribute('viewBox').split(/\s+/)[2]);
      const plotW = W - 68 - 20;
      const days = allDays;
      S.chartGeo = {
        days,
        plotW, PL: 68,
        xs: days.map((d, i) => 68 + (days.length > 1 ? (i / (days.length - 1)) * plotW : plotW / 2)),
        series: view,
      };
      bindChartHover();
    } else {
      S.chartGeo = null;
    }
  }

  function bindProjEditor() {
    const save = $('#pjSave');
    if (!save) return;
    save.addEventListener('click', async () => {
      const pkgs = $('#pjPkgs').value.split(/[\r\n]+/).map((x) => x.trim()).filter(Boolean);
      const markets = $$('.pjMk').filter((c) => c.checked).map((c) => c.value);
      const body = {
        action: 'save',
        id: (S.proj.draft && S.proj.draft.id) || '',
        project: { name: $('#pjName').value.trim(), packages: pkgs, markets, note: $('#pjNote').value.trim() },
      };
      save.disabled = true;
      try {
        const r = await api('/api/projects' + srcParam('?'), {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
        });
        S.meta = await fetchMeta();
        S.proj.cur = r.project.id;
        S.proj.editing = false;
        S.proj.draft = null;
        S.proj.hidden = {};
        toast('项目已保存', 'ok');
        renderProjects();
        renderTop();
      } catch (e) {
        toast('保存失败：' + e.message, 'err');
        save.disabled = false;
      }
    });
    const cancel = $('#pjCancel');
    if (cancel) cancel.addEventListener('click', () => { S.proj.editing = false; S.proj.draft = null; renderProjects(); });
  }

  /* ============================ 变更中心 ============================ */
  function renderChanges() {
    const page = $('#page-changes');
    const dates = (S.meta && S.meta.dates) || [];
    if (!dates.length) { page.innerHTML = emptyBox('📭', '暂无快照', '请先采集。'); return; }

    const to = S.changes.to || dates[dates.length - 1];
    const i = dates.indexOf(to);
    let from = S.changes.from;
    if (from === undefined) from = i > 0 ? dates[i - 1] : 'none';

    const head = `<div class="page-head">
      <h1>变更中心</h1>
      <span class="desc">任意两天快照对比，逐 App 列出变更明细</span>
    </div>`;

    const toolbar = `<div class="toolbar">
      <span class="count">对比</span>
      <select id="cFrom">
        <option value="none" ${from === 'none' ? 'selected' : ''}>（无 · 建立基线）</option>
        ${dates.map((d) => `<option value="${d}" ${from === d ? 'selected' : ''}>${d}</option>`).join('')}
      </select>
      <span class="count">→</span>
      <select id="cTo">
        ${dates.slice().reverse().map((d) => `<option value="${d}" ${to === d ? 'selected' : ''}>${d}</option>`).join('')}
      </select>
      <span class="spacer"></span>
      <button class="btn sm" id="cReport">查看当日报告 →</button>
    </div>`;

    let body = '';
    if (S.diffLoading && !S.diff) {
      body = `<div class="body"><div class="empty"><div class="big">⏳</div>变更数据加载中…（首次约几秒，之后走缓存）</div></div>`;
    } else if (!S.diff || S.diff.isBaseline) {
      body = `<div class="body"><div class="empty"><div class="big">${ic('info')}</div>
        当前为基线快照，没有对比基准。<br>选择两个不同日期，或等明天再采集一次。</div></div>`;
    } else {
      body = `<div class="body">${renderChangeTable(from, to)}</div>`;
    }

    page.innerHTML = head + `<div class="card">${toolbar}</div>` + body;
  }

  /**
   * 变更中心扁平表（2026-09-24 改版，乔哥要求）：
   * 不再按主体分组汇总，每个「App×渠道」一行，直接列出名字/包名/渠道/主体/更新日期/类型/内容。
   * 变更内容是推断出来的：版本号 / 图标 URL / 简介 / 分类 / 包体 逐字段比对新旧记录。
   * 支持 渠道 / 变更类型 / 主体 / 关键词 四个筛选。
   */
  /**
   * 「更新内容」标签（2026-09-29 加，乔哥要求按内容筛选）：
   * 变更类型（新增/消失/改名/上下架/内容更新）粒度太粗，这里进一步拆到具体改了什么，
   * 供「内容筛选」下拉用：改名了 / 改图标了 / 新增上架了 一眼筛出来。
   */
  const CONTENT_TAG_FIELDS = {
    version: '版本更新', logo: '图标更新', desc: '简介更新',
    genres: '分类调整', size: '包体变化', release: '更新日变化',
  };
  const CONTENT_TAG_ORDER = ['新增上架', '图标更新', '简介更新', '版本更新', '包体变化', '分类调整', '更新日变化', '改名', '上下架', '消失'];

  function flattenChanges() {
    const rows = [];
    if (!S.diff || S.diff.isBaseline) return rows;
    for (const d of S.diff.developers || []) {
      const merged = new Map();   // dev 内按 appKey 合并，一个 App 一行、类型可叠加
      const put = (a, ev) => {
        const k = appKeyOf(a);
        if (!k) return;
        if (!merged.has(k)) {
          merged.set(k, { dev: d.name, app: a, old: ev.old || null, types: [], desc: [], tags: [] });
        }
        const r = merged.get(k);
        if (ev.old && !r.old) r.old = ev.old;
        r.types.push(ev.type);
        if (ev.tags) r.tags.push(...ev.tags);
        if (ev.type === 'added') r.desc.push('新增上架');
        else if (ev.type === 'removed') r.desc.push('从清单消失');
        else if (ev.type === 'status') r.desc.push(`状态 <s>${esc(ev.from)}</s> → <b>${esc(ev.to)}</b>`);
        else if (ev.type === 'renamed') r.desc.push(`名称 <s>${esc(ev.from)}</s> → <b>${esc(ev.to)}</b>`);
        else if (ev.type === 'updated') r.desc.push(...(ev.desc && ev.desc.length ? ev.desc : ['内容有变化']));
        if (ev.type === 'removed' || ev.type === 'renamed') r.app = a;   // removed 行显示旧记录（含原更新日期）
      };
      (d.added || []).forEach((a) => put(a, { type: 'added', tags: ['新增上架'] }));
      // desc 在这里现算 —— diff 接口只给 fields，不给人话描述
      (d.updated || []).forEach((u) => put(u.app, {
        type: 'updated', old: u.old, desc: changeDesc(u),
        tags: Object.keys(u.fields || {}).map((k) => CONTENT_TAG_FIELDS[k]).filter(Boolean),
      }));
      (d.statusChanged || []).forEach((s) => put(s.app, { type: 'status', old: s.old, from: s.from, to: s.to, tags: ['上下架'] }));
      (d.renamed || []).forEach((r0) => put(r0.app, { type: 'renamed', old: r0.old, from: r0.from, to: r0.to, tags: ['改名'] }));
      (d.removed || []).forEach((a) => put(a, { type: 'removed', tags: ['消失'] }));
      merged.forEach((r) => rows.push(r));
    }
    // 更新日期新的排前面；没日期的沉底
    rows.sort((x, y) => String(y.app.last_release_date || '').localeCompare(String(x.app.last_release_date || '')));
    return rows;
  }

  function renderChangeTable(from, to) {
    const all = flattenChanges();
    const f = S.chg;
    const rows = all
      .filter((r) => !f.market || r.app.market_name === f.market)
      .filter((r) => !f.dev || r.dev === f.dev)
      .filter((r) => !f.type || r.types.includes(f.type))
      .filter((r) => !f.tag || r.tags.includes(f.tag))
      .filter((r) => {
        if (!f.q) return true;
        const q = f.q.toLowerCase();
        return String(r.app.name || '').toLowerCase().indexOf(q) >= 0
          || String(r.app.bundle_id || '').toLowerCase().indexOf(q) >= 0;
      });

    const markets = orderMarkets(all.map((r) => r.app.market_name));
    const devs = [...new Set(all.map((r) => r.dev))].sort();
    const typeChips = [
      ['', '全部 ' + all.length],
      ...Object.entries(CHANGE_META).map(([k, v]) => [k, v.txt + ' ' + all.filter((r) => r.types.includes(k)).length]),
    ];
    // 内容筛选：把「改了什么」拆到具体动作（改名 / 改图标 / 新增上架…），带各标签命中数
    const tagOpts = [
      ['', '全部内容 ' + all.length],
      ...CONTENT_TAG_ORDER.map((t) => [t, t + ' ' + all.filter((r) => r.tags.includes(t)).length]),
    ];

    const filters = `<div class="toolbar chg-filters">
      <select id="chgTag" title="按「改了什么」筛">${tagOpts.map(([k, t]) => `<option value="${k}" ${f.tag === k ? 'selected' : ''}>${t}</option>`).join('')}</select>
      <select id="chgType">${typeChips.map(([k, t]) => `<option value="${k}" ${f.type === k ? 'selected' : ''}>${t}</option>`).join('')}</select>
      <select id="chgMarket"><option value="">全部渠道</option>${markets.map((m) => `<option ${f.market === m ? 'selected' : ''}>${esc(m)}</option>`).join('')}</select>
      <select id="chgDev"><option value="">全部主体</option>${devs.map((d) => `<option value="${esc(d)}" ${f.dev === d ? 'selected' : ''}>${esc(d)}</option>`).join('')}</select>
      <input id="chgQ" type="search" placeholder="搜 App 名 / 包名" value="${esc(f.q)}">
      <span class="count">${rows.length === all.length ? '共 ' + all.length + ' 个 App 有变更' : '命中 ' + rows.length + ' / ' + all.length}</span>
    </div>`;

    if (!all.length) {
      return filters + `<div class="empty ok"><div class="big">${ic('check')}</div>该区间内所有监控主体均无变更</div>`;
    }

    // 分批渲染：一次最多画 S.chg.limit 行（默认 100），其余点「显示更多」再追加。
    // 全量 2000+ 行一次性塞进 DOM 会把页面卡死 —— 渲染量才是体验的关键，数据照常全量参与筛选统计。
    const LIMIT = Math.max(50, S.chg.limit || 100);
    const shown = rows.slice(0, LIMIT);
    const trs = shown.map((r) => {
      // 图标列：logo 变过的行显示 旧→新 对比，其余只显示当前图标；挂了就静默隐藏
      const oldLogo = r.old ? (r.old.logo || '') : '';
      const newLogo = r.app.logo || '';
      const logoChanged = oldLogo && oldLogo !== newLogo;
      const img = (u, cls) => `<img class="chg-ico ${cls}" tabindex="0" role="button" aria-label="点击查看图标" loading="lazy" src="${esc(u)}" alt="" onerror="this.style.display='none'">`;
      // 新图标被删除（newLogo 为空）时也走对比形态：旧 → 占位，而不是生成一张必然失败的空 src 图
      const newCell = newLogo ? img(newLogo, 'new') : '<span class="chg-ico none new"></span>';
      const iconCell = logoChanged
        ? `<span class="ico-pair">${img(oldLogo, 'old')}<span class="ico-arr" aria-hidden="true">→</span>${newCell}</span>`
        : (newLogo ? img(newLogo, '') : '<span class="chg-ico none"></span>');
      return `<tr>
        <td class="chg-ico-cell">${iconCell}</td>
        <td><span class="app-name">${esc(r.app.name)}</span></td>
        <td><span class="mono">${esc(r.app.bundle_id || '—')}</span></td>
        <td><span class="market m${r.app.market_id}">${esc(r.app.market_name)}</span></td>
        <td class="chg-dev">${esc(r.dev)}</td>
        <td class="nowrap"><b>${fmtDate(r.app.last_release_date)}</b></td>
        <td class="nowrap">${[...new Set(r.types)].map((t) => {
          const m = CHANGE_META[t] || { cls: '', txt: t };
          return `<span class="badge ${m.cls}">${m.txt}</span>`;
        }).join(' ')}</td>
        <td class="chg-desc">${r.desc.length ? r.desc.join('；') : '—'}</td>
      </tr>`;
    }).join('');

    const more = rows.length > LIMIT
      ? `<div class="chg-more"><button class="btn sm" id="chgMore">显示更多（还有 ${rows.length - LIMIT} 条，当前已显示 ${LIMIT}）</button></div>`
      : '';

    return filters + `<div class="tbl-wrap"><table class="dt chg-tbl">
      <thead><tr><th></th><th>App</th><th>包名</th><th>渠道</th><th>所属主体</th><th>更新日期</th><th>变更类型</th><th>更新内容</th></tr></thead>
      <tbody>${trs}</tbody></table></div>` + more;
  }

  /** 筛选条件变了 → 重画变更中心。搜索框重绘后要还焦点，否则打一个字就得点一次输入框 */
  function rerenderChangeTable() {
    renderChanges();
    const inp = $('#chgQ');
    if (inp && S.chg.q) {
      inp.focus();
      try { inp.setSelectionRange(inp.value.length, inp.value.length); } catch (e) { /* ignore */ }
    }
  }

  /**
   * 图标放大（2026-09-29 加，乔哥要求）：点的若是「图标更新」行的对比缩略图，
   * 就把旧、新两张图并排放大，直观看出图标改了什么。
   */
  function openIconBox(img) {
    const box = $('#icoBox');
    if (!box) return;
    const pair = img.closest('.ico-pair');
    // 过滤已隐藏（加载失败 onerror 置了 display:none）与空 src 的图，别把破图带进灯箱
    const imgs = (pair ? Array.from(pair.querySelectorAll('img.chg-ico')) : [img])
      .filter((im) => im.style.display !== 'none' && im.getAttribute('src'));
    if (!imgs.length) return;
    $('#icoBoxImgs').innerHTML = imgs.map((im, i) => `<figure>
        <figcaption>${i === 0 ? (pair ? '旧图标' : '当前图标') : (i === 1 ? '新图标' : '')}</figcaption>
        <img src="${esc(im.getAttribute('src') || '')}" alt="${i === 0 ? '旧图标' : '新图标'}">
      </figure>`).join('');
    $('#icoBoxTitle').textContent = pair ? '图标更新对比（左：旧　右：新）' : '图标预览';
    box.hidden = false;
  }
  function closeIconBox() {
    const box = $('#icoBox');
    if (box) box.hidden = true;
  }

  /* ============================ 监控清单 ============================ */
  function renderWatchlist() {
    const page = $('#page-watch');
    const srcLabel = '七麦';
    const wl = (S.meta && S.meta.watchlist) || [];
    // 快照里各主体的收录状态，用于在清单上直接标注采集异常
    const covByName = {};
    const devByName = {};
    const appCountByName = {};
    ((S.snap && S.snap.developers) || []).forEach((d) => {
      covByName[d.name] = d.coverage;
      devByName[d.name] = d;
      if (d.summary && d.summary.unique_apps > 0) appCountByName[d.name] = d.summary.unique_apps;
    });

    page.innerHTML = `
      <div class="page-head">
        <h1>七麦监控清单</h1>
        <span class="desc">支持公司全称、包名、七麦 AppID 或七麦应用链接，一行一个</span>
      </div>

      <div class="card">
        <header><h3>新增监控主体（七麦）</h3>
          <span class="sub">支持粘贴公司全称 / 安卓包名 / 七麦 AppID / 七麦应用链接，每行一条</span>
        </header>
        <div class="body">
          <div class="field">
            <label>主体清单（每行一条）</label>
            <textarea id="wlBatch" rows="5" spellcheck="false" placeholder="示例科技有限公司&#10;com.example.demo&#10;https://www.qimai.cn/andapp/baseinfo/appid/9736486"></textarea>
          </div>
          <div class="row" style="margin-top:10px;align-items:flex-end">
            <div class="field grow" style="max-width:280px">
              <label>备注（可选，统一追加给本批全部主体）</label>
              <input type="text" id="wlNote" placeholder="例如：主要竞品">
            </div>
            <button class="btn" id="wlParse">解析预览</button>
            <button class="btn primary" id="wlAddAll" disabled>批量加入七麦清单</button>
          </div>
          <div id="wlPreview"></div>
        </div>
      </div>

      <div class="card">
        <header><h3>按 App 名 / 包名反查主体（七麦）</h3><span class="sub">通过七麦接口快速反查开发商主体名称并加入七麦清单</span></header>
        <div class="body">
          <div class="row">
            <div class="field grow">
              <label>App 名称或包名（部分关键词即可）</label>
              <input type="text" id="lkWord" placeholder="例如：交通违规出行 或 com.example.app" autocomplete="off">
            </div>
            <button class="btn primary" id="lkGo">反查所属主体</button>
          </div>
          <div id="lkOut"></div>
        </div>
      </div>

      <div class="card">
        <header><h3>当前七麦监控主体</h3><span class="sub">${wl.length} 家</span>
          <span class="right">
            <button class="btn sm" id="wlPrune" type="button" title="仅移除已确认未收录或无应用的主体，不会误删待采集主体">清理失效/无应用</button>
            <button class="btn sm" id="wlCollect" type="button">${ic('refresh')}立即采集</button>
          </span>
        </header>
        <div class="body tight">
          ${wl.length ? wl.map((d) => {
            const devHref = qimaiDevPageUrl(devByName[d.name], d);
            const linkHtml = devHref
              ? `<a href="${esc(devHref)}" target="_blank" rel="noreferrer" title="查看该主体最新更新 App 的七麦同开发者应用">同开发者应用 ↗</a>`
              : '<span style="color:var(--muted)">待采集定位</span>';
            const seedTxt = (appCountByName[d.name] > 0 || d.qimai_synced_at)
              ? ` · 七麦已采集 ${appCountByName[d.name] || d.qimai_app_count || (d.seed_app_ids || []).length} 款 App`
              : ((d.seed_bundles && d.seed_bundles.length)
                ? ` · 待七麦首次定位（初始线索 ${d.seed_bundles.length} 个包名，采集后替换为七麦原生 App）`
                : ' · 待七麦首次检索');
            return `
            <div class="wl-item">
              <div class="avatar">${esc(String(d.name).slice(0, 1))}</div>
              <div>
                <div class="nm">${esc(d.name)}${covByName[d.name] && covByName[d.name] !== 'ok' ? ' ' + coverageBadge({ coverage: covByName[d.name] }) : ''}</div>
                <div class="id mono">
                  ${esc(d.developer_id)}${esc(seedTxt)}
                  &nbsp;·&nbsp; ${linkHtml}
                </div>
                ${d.note ? `<div class="note">${esc(d.note)}</div>` : ''}
              </div>
              <div class="acts">
                <button class="btn sm danger" data-del="${esc(d.name)}">移除</button>
              </div>
            </div>`;
          }).join('')
            : `<div class="empty"><div class="big">${ic('list')}</div>还没有${srcLabel}监控主体</div>`}
        </div>
      </div>

      <div class="card">
        <header><h3>${srcLabel}采集任务</h3>
          <span class="sub">直连七麦加密签名接口抓取</span>
          <span class="right" id="taskState"></span>
        </header>
        <div class="body">
          <div class="log" id="taskLog">等待任务…</div>
        </div>
      </div>`;

    bindWatchlist();
    refreshTask();
    // 重绘后恢复上一次反查结果（加入清单会触发重绘）
    if (S.lookup) renderLookupResult(S.lookup);
    S._watchMeta = S.meta;
  }

  function bindWatchlist() {
    const isQm = S.source === 'qimai';
    const noteEl = $('#wlNote');
    const ta = $('#wlBatch');
    const prev = $('#wlPreview');
    const addAll = $('#wlAddAll');

    let parsed = [];        // 最近一次解析结果（本地推断 或 服务端联网查名后）

    /** 本地即时解析（不联网）：按当前数据源识别输入格式 */
    function localParse(text) {
      const out = [];
      const seen = new Set();
      String(text || '').split(/[\r\n]+/).forEach((line) => {
        const raw = line.replace(/^[-*•\d.、)\s]+/, '').trim();
        if (!raw || raw.charAt(0) === '#') return;
        const it = { input: raw, kind: 'name', src: 'name', name: '', developer_id: '', error: null };
        if (true) {
          if (/^https?:\/\//i.test(raw)) {
            const qmM = /(?:\/appid\/|[?&]appid=)(\d{4,10})/i.exec(raw);
            it.kind = 'qimai_app'; it.src = 'url';
            if (/qimai\.cn/i.test(raw) && qmM) it.qimai_app_id = qmM[1];
            else it.error = '请粘贴包含 appid 的七麦应用链接';
          } else if (/^\d{4,10}$/.test(raw)) {
            it.kind = 'qimai_app'; it.src = 'id'; it.qimai_app_id = raw;
          } else if (/^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z0-9_]+){2,}$/.test(raw)) {
            it.kind = 'bundle'; it.src = 'bundle'; it.bundle_id = raw;
          } else {
            it.name = raw; it.developer_id = md5(raw);
          }
          const k = it.qimai_app_id ? ('qm:' + it.qimai_app_id) : (it.bundle_id ? ('pkg:' + it.bundle_id) : (it.developer_id || 'n:' + it.name));
          if (seen.has(k)) it.duplicate_in_batch = true;
          seen.add(k);
        }
        out.push(it);
      });
      return out;
    }

    const wlList = () => ((S.meta && S.meta.watchlist) || []);
    const inList = (it) => wlList().some((d) => d.name === it.name ||
      (it.developer_id && d.developer_id === it.developer_id));

    function renderPreview(resolved) {
      if (!parsed.length) { prev.innerHTML = ''; addAll.disabled = true; addAll.textContent = '批量加入七麦清单'; return; }
      const rows = parsed.map((it) => {
        const dup = inList(it);
        const state = it.error
          ? `<span class="badge warn" title="${esc(it.error)}">${esc(it.error)}</span>`
          : dup ? '<span class="badge off">已在清单</span>'
            : '<span class="badge on">可加入</span>';
        const needNet = it.kind === 'url' || it.kind === 'qimai_app' || it.kind === 'bundle';
        const nameCell = needNet && !it.name
          ? `<span class="app-name" style="color:var(--muted-2)">${isQm ? '待点解析提取主体' : '名称待解析'}</span><div class="app-sub">${isQm ? '请点击「解析预览」反查开发商主体名' : '先按 ID 占位，加入后可改名'}</div>`
          : `<span class="app-name">${esc(it.name || '—')}</span>`;
        const typeBadge = it.src === 'url' ? '<span class="badge upd">网址</span>'
          : (it.src === 'id' ? `<span class="badge upd">${isQm ? 'AppID' : 'ID'}</span>`
            : (it.src === 'bundle' ? '<span class="badge upd">包名</span>' : '<span class="badge">名称</span>'));
        return `<tr>
          <td>${typeBadge}</td>
          <td>${nameCell}</td>
          <td><span class="mono">${esc(it.developer_id || '—')}</span></td>
          <td>${state}</td>
          <td class="hint-cell" title="${esc(it.input)}">${esc(it.input)}</td>
        </tr>`;
      }).join('');
      const okCount = parsed.filter((it) => !it.error && (it.name || !isQm) && !inList(it)).length;
      prev.innerHTML = `
        <div class="sec" style="margin-top:12px">
          <div class="sec-hd">解析结果 <span class="n">${parsed.length}</span>
            <span style="margin-left:8px;font-weight:400;color:var(--muted)">可加入 ${okCount} 条${resolved ? ' · 已联网查名' : ''}</span>
          </div>
          <div class="tbl-wrap"><table class="dt">
            <thead><tr><th>类型</th><th>主体名称</th><th>developer_id</th><th>状态</th><th>原始输入</th></tr></thead>
            <tbody>${rows}</tbody>
          </table></div>
        </div>`;
      addAll.disabled = okCount === 0;
      addAll.textContent = okCount ? `批量加入七麦清单（${okCount}）` : '批量加入七麦清单';
    }

    let parseTimer = null;
    function onInput() {
      clearTimeout(parseTimer);
      parseTimer = setTimeout(() => { parsed = localParse(ta.value); renderPreview(false); }, 150);
    }
    ta.addEventListener('input', onInput);
    ta.addEventListener('change', onInput);
    ta.addEventListener('paste', () => setTimeout(onInput, 0));

    $('#wlParse').addEventListener('click', async () => {
      const btn = $('#wlParse');
      parsed = localParse(ta.value);
      if (!parsed.length) { toast('请先粘贴主体名称或链接（每行一条）', 'err'); return; }
      const needsLookup = parsed.some((it) => ['url', 'qimai_app', 'bundle'].includes(it.kind) && !it.error);
      if (!needsLookup) {
        renderPreview(false);
        toast('全部是公司全称，已本地算好 ID，可直接加入', 'ok');
        return;
      }
      btn.disabled = true;
      btn.textContent = '解析中…';
      try {
        const r = await api('/api/import-dev-url' + srcParam('?'), {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: ta.value }),
        });
        parsed = r.items && r.items.length ? r.items : parsed;
        renderPreview(true);
        const unnamed = parsed.filter((x) => !x.name && !x.error).length;
        toast(unnamed ? `解析完成，${unnamed} 条未查到主体名称` : '解析完成', unnamed ? 'err' : 'ok');
      } catch (e) {
        toast('解析失败：' + e.message, 'err');
        renderPreview(false);
      } finally {
        btn.disabled = false;
        btn.textContent = '解析预览';
      }
    });

    addAll.addEventListener('click', async () => {
      const items = parsed.filter((it) => !it.error && (it.name || !isQm) && !inList(it))
        .map((it) => ({
          name: it.name || '',
          developer_id: it.developer_id,
          note: noteEl.value.trim(),
          ...(it.seed_app_ids ? { seed_app_ids: it.seed_app_ids } : {}),
          ...(it.seed_bundles ? { seed_bundles: it.seed_bundles } : {}),
        }));
      if (!items.length) { toast('没有可加入的条目', 'err'); return; }
      addAll.disabled = true;
      try {
        const r = await api('/api/watchlist' + srcParam('?'), {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'add-batch', items }),
        });
        toast(`已加入 ${r.added_count} 家主体` + (r.skipped_count ? `，跳过 ${r.skipped_count} 家（已存在）` : ''), 'ok');
        ta.value = '';
        parsed = [];
        S.meta = await fetchMeta();
        renderWatchlist(); renderTop();
      } catch (e) {
        toast(e.message, 'err');
        addAll.disabled = false;
      }
    });

    $$('[data-del]').forEach((b) => b.addEventListener('click', async () => {
      const name = b.dataset.del;
      if (!(await askConfirm({ title: '移除「' + name + '」？', body: '仅从七麦监控清单移除，历史快照不会被删除。', okText: '移除', danger: true }))) return;
      try {
        await api('/api/watchlist' + srcParam('?'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'remove', name }),
        });
        toast('已移除：' + name, 'ok');
        S.meta = await fetchMeta();
        renderWatchlist(); renderTop();
      } catch (e) { toast(e.message, 'err'); }
    }));

    $('#wlCollect').addEventListener('click', showCollectDialog);
    const wlPrune = $('#wlPrune');
    if (wlPrune) {
      wlPrune.addEventListener('click', async () => {
        if (!(await askConfirm({
          title: '清理七麦失效或无应用主体？',
          body: '仅移除最新快照中确认「未收录 / 无应用」的 0 应用主体，不会删除尚未采集（待采集）的主体。',
          okText: '开始清理',
          danger: true,
        }))) return;
        wlPrune.disabled = true;
        try {
          const r = await api('/api/watchlist' + srcParam('?'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'prune-empty' }),
          });
          if (r.removed_count > 0) {
            toast(`已清理 ${r.removed_count} 家失效/无应用主体，剩余 ${r.remaining_count} 家`, 'ok');
            S.meta = await fetchMeta();
            await loadSnapshot();
            renderWatchlist(); renderTop();
          } else {
            toast('当前没有可清理的已确认失效/无应用主体', 'ok');
          }
        } catch (e) { toast(e.message, 'err'); }
        finally { wlPrune.disabled = false; }
      });
    }
    ta.focus();

    // ---- 按 App 名反查主体 ----
    const lkGo = $('#lkGo');
    if (lkGo) {
      const doLookup = async () => {
        const w = $('#lkWord').value.trim();
        const out = $('#lkOut');
        if (!w) { toast('请输入 App 名称或包名', 'err'); return; }
        lkGo.disabled = true;
        out.innerHTML = '<div class="skeleton">正在调用七麦接口查询…</div>';
        try {
          renderLookupResult(await api('/api/lookup?word=' + encodeURIComponent(w) + srcParam('&')));
        } catch (e) {
          S.lookup = null;
          out.innerHTML = `<div class="empty">反查失败：${esc(e.message)}</div>`;
        } finally { lkGo.disabled = false; }
      };
      lkGo.addEventListener('click', doLookup);
      $('#lkWord').addEventListener('keydown', (e) => { if (e.key === 'Enter') doLookup(); });
    }
  }

  /** 渲染「按 App 名反查」结果：按开发者聚合，突出“你要的主体名就是它” */
  function renderLookupResult(r) {
    S.lookup = r;
    const out = $('#lkOut');
    if (!out) return;
    const isQm = S.source === 'qimai' || (r && r.source === 'qimai');
    const apps = ((r && r.apps) || []).filter((a) => a.developer_name);
    if (!apps.length) {
      out.innerHTML = `<div class="empty">没有匹配到带开发者信息的 App。<br>换个更完整的 App 名再试，或直接在上一张卡片里按主体名添加。</div>`;
      return;
    }
    const byDev = new Map();
    for (const a of apps) {
      if (!byDev.has(a.developer_name)) {
        byDev.set(a.developer_name, { name: a.developer_name, id: a.developer_id, ok: !!a.developer_md5_ok, apps: [] });
      }
      byDev.get(a.developer_name).apps.push(a);
    }
    const inWl = ((S.meta && S.meta.watchlist) || []).map((x) => x.name);

    out.innerHTML = `<div class="lk-res">${[...byDev.values()].map((d) => {
      const has = inWl.indexOf(d.name) >= 0;
      const devUrl = (d.apps[0] && d.apps[0].qimai_url) || ('https://www.qimai.cn/search/android/search/' + encodeURIComponent(d.name));
      return `<div class="lk-dev">
        <div class="lk-hd">
          <span class="nm">${esc(d.name)}</span>
          ${d.ok ? '<span class="badge on">MD5 校验通过</span>' : '<span class="badge warn">校验未通过</span>'}
          <span class="right">
            <a class="btn sm ghost" href="${esc(devUrl)}" target="_blank" rel="noreferrer">${isQm ? '七麦详情 ↗' : '开发者页 ↗'}</a>
            <button class="btn sm ${has ? '' : 'primary'}" data-lkadd="${esc(d.name)}" ${has ? 'disabled' : ''}>${has ? '已在清单中' : '加入监控清单'}</button>
          </span>
        </div>
        <div class="lk-id mono">${esc(d.id)}</div>
        <div class="lk-apps">${d.apps.map((a) => `<span class="lk-app">${esc(a.name)}<i>${esc(a.market_name)}</i></span>`).join('')}</div>
      </div>`;
    }).join('')}</div>
    <div class="hint-line">结果可能混入推荐 App，请核对名称。</div>`;

    $$('[data-lkadd]').forEach((b) => b.addEventListener('click', async () => {
      const name = b.dataset.lkadd;
      const devObj = byDev.get(name);
      const seedIds = devObj ? [...new Set(devObj.apps.map((x) => x.qimai_app_id).filter(Boolean))] : [];
      const seedPkgs = devObj ? [...new Set(devObj.apps.map((x) => x.bundle_id).filter(Boolean))] : [];
      try {
        await api('/api/watchlist' + srcParam('?'), {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'add',
            name,
            note: '通过 App 名反查加入',
            ...(isQm && seedIds.length ? { seed_app_ids: seedIds } : {}),
            ...(isQm && seedPkgs.length ? { seed_bundles: seedPkgs } : {}),
          }),
        });
        toast('已加入监控清单：' + name, 'ok');
        S.meta = await fetchMeta();
        renderWatchlist();
        renderTop();
        toast('可点「立即采集」拉取该主体数据', 'ok');
      } catch (e) { toast(e.message, 'err'); }
    }));
  }

  // ---------------------------------------------------------------- 登录状态徽章与工具
  function paintLoginChip(state, text) {
    const el = $('#topLogin');
    if (!el) return;
    el.className = 'login-chip ' + state;
    const t = $('#topLoginTxt');
    if (t) t.textContent = text;
  }

  function fmtUntil(iso) {
    if (!iso) return '';
    try {
      const d = new Date(iso);
      return d.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
    } catch (e) { return String(iso).slice(0, 16); }
  }

  /* ============================ 采集任务 ============================ */
  async function showQimaiCollectDialog() {
    const m = $('#qimaiCollectModal');
    if (!m) return;
    const btnResume = $('#qmOptResume');
    if (btnResume) btnResume.hidden = true;
    openModal(m);
    loadQimaiAccts();
    api('/api/qimai/collect-resume').then((rs) => {
      if (!btnResume || !rs || !rs.available) return;
      btnResume.hidden = false;
      $('#qmOptResumeN').textContent = `剩 ${rs.remaining} 家`;
      const d = $('#qmOptResumeD');
      if (d) d.textContent = `已采 ${rs.done}/${rs.total} 家（${rs.pct}%），接着今天进度继续`;
    }).catch(() => {});
    refreshQimaiTask();
  }

  async function startQimaiCollect(mode, extra = {}) {
    const body = Object.assign({ mode }, extra);
    try {
      const r = await api('/api/qimai/collect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (r && r.started) {
        const label = mode === 'projects' ? '项目对比快采'
          : (mode === 'developers' ? '指定主体采集'
            : (mode === 'resume' ? '继续七麦采集' : '七麦轮转采集'));
        toast(`${label}已启动`, 'ok');
        pollQimaiTask();
        pollProgress();
      }
    } catch (e) {
      toast(e.message, 'err');
    }
  }

  let qmTaskTimer = null;
  function paintQimaiTask(t) {
    const stEl = $('#qmTaskState');
    const logEl = $('#qmCollectLog');
    const stopBtn = $('#qmStopBtn');
    if (!t) return;
    if (stopBtn) stopBtn.hidden = !t.running;
    if (stEl) {
      stEl.innerHTML = t.running
        ? `<span class="badge upd">七麦采集中（${esc(t.mode || '')}）…</span>`
        : (t.finishedAt ? (t.ok ? '<span class="badge on">上次已完成</span>' : `<span class="badge off">${t.partial ? '部分完成' : '失败'}</span>`) : '');
    }
    if (logEl) {
      const lines = t.log || [];
      if (lines.length || t.running) {
        logEl.hidden = false;
        logEl.textContent = lines.join('\n') || '正在启动七麦采集…';
        logEl.scrollTop = logEl.scrollHeight;
      } else {
        logEl.hidden = true;
      }
    }
  }

  async function pollQimaiTask() {
    try {
      const t = await api('/api/qimai/task');
      paintQimaiTask(t);
      if (S.source === 'qimai') paintTask(t);
      if (t.running) {
        clearTimeout(qmTaskTimer);
        qmTaskTimer = setTimeout(pollQimaiTask, 1200);
      } else if (t.finishedAt && !t._handled) {
        t._handled = true;
        if (t.ok || t.partial) {
          toast(t.ok ? '七麦采集完成，数据已刷新' : '七麦采集部分完成，已保存已采数据', t.ok ? 'ok' : 'err');
          if (S.source === 'qimai') {
            S.meta = await fetchMeta();
            await loadSnapshot();
            await loadDiff(undefined, undefined, !['changes', 'report'].includes(S.tab));
            renderAll();
          }
        } else {
          toast('七麦采集失败，请查看采集日志', 'err');
        }
      }
    } catch (e) { /* ignore */ }
  }

  function refreshQimaiTask() {
    api('/api/qimai/task').then((t) => {
      paintQimaiTask(t);
      if (t.running) pollQimaiTask();
    }).catch(() => {});
  }

  async function stopQimaiCollect() {
    try {
      const r = await api('/api/qimai/stop', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      if (r && r.stopped) toast('已发送暂停指令，正在保存已采进度…', 'ok');
      else toast((r && r.message) || '当前没有运行中的七麦采集任务', 'ok');
      pollProgress();
      refreshQimaiTask();
    } catch (e) {
      toast(e.message, 'err');
    }
  }

  async function showCollectDialog() {
    return showQimaiCollectDialog();
  }

  function paintTask(t) {
    const logEl = $('#taskLog');
    const stEl = $('#taskState');
    if (!logEl || !stEl) return;
    if (!t || (!t.running && !(t.log && t.log.length))) {
      logEl.textContent = '等待任务…';
      stEl.innerHTML = '';
      return;
    }
    logEl.innerHTML = t.log.map((l) => {
      if (/^\[err\]|失败|FATAL/.test(l)) return `<span class="err">${esc(l)}</span>`;
      if (/完成|已保存|已生成/.test(l)) return `<span class="ok">${esc(l)}</span>`;
      if (/⚠|!/.test(l)) return `<span class="warn">${esc(l)}</span>`;
      return esc(l);
    }).join('\n');
    logEl.scrollTop = logEl.scrollHeight;
    stEl.innerHTML = t.running
      ? '<span class="badge upd">运行中…</span>'
      : (t.finishedAt ? (t.ok ? '<span class="badge on">已完成</span>' : `<span class="badge off">${t.partial ? '部分完成' : '失败'}</span>`) : '');
  }

  function refreshTask() {
    api('/api/qimai/task').then((t) => {
      paintTask(t);
      paintQimaiTask(t);
      if (t && t.running) pollQimaiTask();
    }).catch(() => {});
  }

  /* ============================ 后台采集状态同步 ============================ */
  function paintProgress(p) {
    if (!p) return;
    const running = !!p.running;
    const topStop = $('#topStop');
    if (topStop) topStop.hidden = !(!S.readonly && running);
    const navC = $('#navCollect');
    if (navC) navC.textContent = running ? '运行中' : '';
  }

  async function pollProgress() {
    try {
      const p = await api('/api/qimai/progress');
      paintProgress(p);
      clearTimeout(S.spTimer);
      S.spTimer = setTimeout(pollProgress, p && p.running ? 3000 : 30000);
    } catch (e) { /* 服务不可达时静默，下轮再试 */ }
  }

  /* ============================ 采集中心 ============================ */
  function fmtDur(sec) {
    if (!sec || sec < 0) return '—';
    const s = Math.round(sec);
    if (s < 60) return s + 's';
    const m = Math.floor(s / 60);
    const r = s % 60;
    if (m < 60) return `${m}m ${r}s`;
    const h = Math.floor(m / 60);
    return `${h}h ${m % 60}m`;
  }

  function pipeStepsFor(d) {
    const isQm = d.source === 'qimai';
    const phase = d.phase || 'idle';
    const step = d.step || phase;
    const isDone = phase === 'done';
    const isPaused = phase === 'paused' || phase === 'partial';
    const isErr = phase === 'aborted' || phase === 'failed' || phase === 'error';
    const defs = isQm
      ? [
          { key: 'login', title: '登录态与 IP 校验', sub: '账号可用性 · 冷却检查' },
          { key: 'collect', title: '轮转采集 & 10001隔离', sub: '分批推进 · 异常跳过' },
          { key: 'save', title: '合并快照落盘', sub: '去重聚合 · 更新历史' },
          { key: 'report', title: '生成变更报告', sub: '对比昨日 · 识别变化' },
        ]
      : [
          { key: 'preflight', title: '账号池校验 / 自动重登', sub: 'a1 / a2 / a3 就绪检查' },
          { key: 'collect', title: '主体页采集 (04)', sub: '拉取主体与包清单' },
          { key: 'enrich', title: '下载量/详情补全 (06)', sub: '补充近7日与累计量' },
          { key: 'report', title: '生成变更报告 (05)', sub: '输出版本与上下架Diff' },
        ];
    let activeIdx = -1;
    if (isDone) activeIdx = 4;
    else if (step === 'login' || step === 'preflight') activeIdx = 0;
    else if (step === 'collect') activeIdx = 1;
    else if (step === 'save' || step === 'enrich') activeIdx = 2;
    else if (step === 'report') activeIdx = 3;
    return defs.map((st, idx) => {
      let cls = '';
      let badge = String(idx + 1);
      let stateTxt = '待执行';
      if (isDone || idx < activeIdx) {
        cls = 'is-done';
        badge = '✓';
        stateTxt = '已完成';
      } else if (idx === activeIdx) {
        if (isErr) { cls = 'is-err'; badge = '✕'; stateTxt = '异常'; }
        else if (isPaused) { cls = 'is-warn'; badge = '❚❚'; stateTxt = '已暂停'; }
        else { cls = 'is-active'; stateTxt = '进行中'; }
      }
      return `<div class="cc-step ${cls}">
        <span class="cc-step-dot">${badge}</span>
        <div class="cc-step-body">
          <div class="cc-step-top"><span class="cc-step-title">${esc(st.title)}</span><span class="cc-step-st">${stateTxt}</span></div>
          <div class="cc-step-sub">${esc(st.sub)}</div>
        </div>
      </div>`;
    }).join('');
  }

  const CC_ITEM_STATE = {
    ok: { cls: 'ok', txt: '完成', grp: 'ok' },
    running: { cls: 'warn', txt: '采集中', grp: 'running' },
    pending: { cls: 'off', txt: '排队中', grp: 'other' },
    skipped: { cls: 'off', txt: '跳过', grp: 'other' },
    no_apps: { cls: 'off', txt: '无在架App', grp: 'ok' },
    not_indexed: { cls: 'off', txt: '未收录', grp: 'other' },
    error: { cls: 'err', txt: '失败', grp: 'err' },
    rate_limited: { cls: 'err', txt: '限流', grp: 'err' },
    ip_blocked: { cls: 'err', txt: 'IP风控', grp: 'err' },
    login_required: { cls: 'err', txt: '需登录', grp: 'err' },
    account_limited: { cls: 'err', txt: '额度受限', grp: 'err' },
  };

  function ccLogHtml(logs) {
    if (!logs || !logs.length) return '<div class="cc-log-empty">暂无最近运行日志</div>';
    return logs.map((line) => {
      const s = String(line || '');
      let cls = 'cc-log-line';
      if (/错误|失败|10001|风控|冷却|限流|403|429|error|aborted|expired/i.test(s)) cls += ' l-err';
      else if (/完成|成功|通过|已保存|saved|done|ok\b/i.test(s)) cls += ' l-ok';
      else if (/警告|跳过|暂停|等待|重试|warn|skip|retry/i.test(s)) cls += ' l-warn';
      return `<div class="${cls}">${esc(s)}</div>`;
    }).join('');
  }

  async function renderCollectCenter() {
    clearTimeout(S.ccTimer);
    const page = $('#page-collect');
    if (!page) return;
    let d;
    try {
      d = await api('/api/collect/overview?source=' + encodeURIComponent(S.source));
    } catch (e) {
      page.innerHTML = `<div class="empty">加载采集中心失败：${esc(e.message)}</div>`;
      return;
    }
    if (S.tab !== 'collect') return;

    const isQm = d.source === 'qimai';
    const srcLabel = '七麦数据';
    const acctSum = d.accounts_summary || {};
    const activeAcct = d.active_account;
    const pctVal = Math.max(0, Math.min(100, Number(d.pct || 0)));
    const pacingTxt = isQm
      ? `间隔 ${d.pacing && d.pacing.min_gap_ms ? d.pacing.min_gap_ms : 1800}ms · 每批 ${d.pacing && d.pacing.slice_size ? d.pacing.slice_size : 50} 家`
      : `轮转 ${d.pacing && d.pacing.groups ? d.pacing.groups : 3} 组 · 页限 ${d.pacing && d.pacing.page_cap ? d.pacing.page_cap : 210}`;
    const egressTxt = isQm
      ? (d.egress && d.egress.ip_cooldown && d.egress.ip_cooldown.active
          ? `${d.egress.label}（冷却剩 ${d.egress.ip_cooldown.remain_min}m）`
          : (d.egress && d.egress.label) || '服务器直连')
      : '服务器直连（a1 / a2 / a3 轮转）';

    let pulseCls = 'is-idle';
    let stateTag = '<span class="badge">空闲</span>';
    if (d.running) {
      pulseCls = 'is-run';
      stateTag = '<span class="badge on">采集中</span>';
    } else if (d.phase === 'paused' || d.phase === 'partial') {
      pulseCls = 'is-warn';
      stateTag = '<span class="badge warn">已暂停</span>';
    } else if (d.phase === 'done') {
      pulseCls = 'is-ok';
      stateTag = '<span class="badge on">最近一次完成</span>';
    } else if (d.phase === 'aborted' || d.phase === 'failed') {
      pulseCls = 'is-err';
      stateTag = '<span class="badge err">最近一次异常</span>';
    }

    const items = (d.developers || []).slice();
    items.sort((a, b) => {
      const rank = (s) => (s === 'running' ? 0 : (['error', 'rate_limited', 'ip_blocked', 'login_required', 'account_limited'].includes(s) ? 1 : (s === 'ok' ? 2 : 3)));
      return rank(a.state) - rank(b.state);
    });
    const grpOf = (s) => (CC_ITEM_STATE[s] && CC_ITEM_STATE[s].grp) || 'other';
    const counts = {
      all: items.length,
      running: items.filter((it) => grpOf(it.state) === 'running').length,
      ok: items.filter((it) => grpOf(it.state) === 'ok').length,
      err: items.filter((it) => grpOf(it.state) === 'err').length,
    };
    const flt = S.ccFilter || 'all';
    const filteredItems = flt === 'all' ? items : items.filter((it) => grpOf(it.state) === flt);
    const showItems = filteredItems.slice(0, 120);
    const logs = d.log || [];
    const targetVal = d.current_dev ? (d.current_dev + (isQm && d.current_bundle ? ` (${d.current_bundle})` : '')) : '当前空闲';
    const acctVal = activeAcct
      ? `${activeAcct.label || activeAcct.id}${activeAcct.username ? ' · ' + activeAcct.username : ''}`
      : '未指定';

    page.innerHTML = `
      <div class="cc-head">
        <div class="cc-title-row">
          <span class="cc-pulse ${pulseCls}" aria-hidden="true"></span>
          <h2>采集中心</h2>
          <span class="cc-src-tag">${srcLabel}</span>
          ${stateTag}
          ${d.mode ? `<span class="badge">模式：${esc(d.mode)}</span>` : ''}
        </div>
        <div class="cc-ops">
          <button class="btn sm" type="button" id="ccRefresh">刷新</button>
          ${!S.readonly ? `<button class="btn sm" type="button" id="ccAccts">七麦账号池</button>` : ''}
          ${!S.readonly && d.running ? '<button class="btn sm danger" type="button" id="ccStop">暂停采集</button>' : ''}
          ${!S.readonly && !d.running ? '<button class="btn sm primary" type="button" id="ccStart">发起采集</button>' : ''}
        </div>
      </div>

      <div class="cc-stepper">${pipeStepsFor(d)}</div>

      <div class="cc-hero ${d.running ? 'is-running' : ''}">
        <div class="cc-hero-top">
          <div>
            <div class="cc-hero-title">${esc(d.phase_label || '当前空闲 · 等待下一次调度')}</div>
            <div class="cc-hero-sub">最近更新：${fmtTime(d.updated_at)}</div>
          </div>
          <div class="cc-hero-stat">
            <span class="cc-hero-pct">${pctVal.toFixed(0)}<small>%</small></span>
            <span class="cc-hero-frac">${num(d.done)} / ${num(d.total)} 家</span>
          </div>
        </div>
        <div class="cc-prog-track"><div class="cc-prog-fill" style="width:${pctVal}%"></div></div>
        <div class="cc-meta-grid">
          <div class="cc-meta-tile">
            <span class="k">当前目标</span>
            <strong title="${esc(targetVal)}">${esc(targetVal)}</strong>
          </div>
          <div class="cc-meta-tile">
            <span class="k">执行账号</span>
            <strong title="${esc(acctVal)}">${esc(acctVal)}</strong>
          </div>
          <div class="cc-meta-tile">
            <span class="k">出口与风控</span>
            <strong title="${esc(egressTxt)}">${esc(egressTxt)}</strong>
          </div>
          <div class="cc-meta-tile">
            <span class="k">节流与耗时</span>
            <strong>${esc(fmtDur(d.elapsed_sec))}${d.eta_sec ? ` · 剩 ${esc(fmtDur(d.eta_sec))}` : ''}</strong>
            <span class="sub">${esc(pacingTxt)}</span>
          </div>
        </div>
        ${d.last_error ? `<div class="cc-alert">${ic('alert')}<span>最近告警：${esc(d.last_error)}</span></div>` : ''}
      </div>

      <div class="cc-kpis">
        <div class="kpi k1"><div class="label">主体覆盖进度</div>
          <div class="val">${num(d.done)}<small>/ ${num(d.total)}</small></div>
          <div class="foot">完成度 ${pctVal.toFixed(1)}%</div></div>
        <div class="kpi k2"><div class="label">已采集 App 记录</div>
          <div class="val">${num(d.records_done || 0)}<small>条</small></div>
          <div class="foot">${d.enrich ? `补全成功 ${num(d.enrich.ok || 0)} / 失败 ${num(d.enrich.failed || 0)}` : '快照实时累计'}</div></div>
        <div class="kpi k3"><div class="label">账号池可采集</div>
          <div class="val">${num(acctSum.usable || 0)}<small>/ ${num(acctSum.total || 0)}</small></div>
          <div class="foot">冷却 ${num(acctSum.cooling || 0)} · 需重登 ${num(acctSum.expired || 0)} · 托管 ${num(acctSum.saved_creds || 0)}</div></div>
        <div class="kpi k4"><div class="label">异常 / 限流拦截</div>
          <div class="val">${num((d.stats && d.stats.errors) || 0)}<small>次</small></div>
          <div class="foot">${isQm ? '10001 未收录自动隔离跳过' : `额度耗尽 ${num(acctSum.quota_exhausted || 0)} 号`}</div></div>
      </div>

      <div class="card cc-diag-card">
        <div class="card-hd"><h3>实时诊断与风控策略</h3></div>
        <div class="body">
          <div class="cc-recs">
            ${(d.recommendations || []).map((r) => `<div class="cc-rec ${esc(r.level || 'info')}"><b>${esc(r.title)}</b><span>${esc(r.desc)}</span></div>`).join('')}
          </div>
        </div>
      </div>

      <div class="cc-workspace">
        <div class="card cc-pane">
          <div class="card-hd cc-pane-hd">
            <h3>主体执行流水</h3>
            <div class="cc-filter-tabs" role="tablist" aria-label="状态筛选">
              <button type="button" class="${flt === 'all' ? 'active' : ''}" data-cc-flt="all">全部 (${counts.all})</button>
              <button type="button" class="${flt === 'running' ? 'active' : ''}" data-cc-flt="running">采集中 (${counts.running})</button>
              <button type="button" class="${flt === 'ok' ? 'active' : ''}" data-cc-flt="ok">已完成 (${counts.ok})</button>
              <button type="button" class="${flt === 'err' ? 'active' : ''}" data-cc-flt="err">异常 (${counts.err})</button>
            </div>
          </div>
          <div class="body tight">
            ${showItems.length ? `<div class="cc-tbl-scroll"><table class="dt">
              <thead><tr><th>主体</th><th>状态</th><th class="num">记录数</th><th>备注 / 原因</th></tr></thead>
              <tbody>
                ${showItems.map((it) => {
                  const st = CC_ITEM_STATE[it.state] || { cls: 'off', txt: it.state || '—' };
                  return `<tr><td><span class="cc-dev-name">${esc(it.name)}</span></td><td><span class="acct-tag ${st.cls}">${esc(st.txt)}</span></td><td class="num">${num(it.records || 0)}</td><td class="cc-dev-why">${esc(it.reason || '—')}</td></tr>`;
                }).join('')}
              </tbody>
            </table></div>` : '<div class="empty">当前筛选下暂无主体执行记录</div>'}
          </div>
        </div>
        <div class="card cc-pane">
          <div class="card-hd cc-pane-hd">
            <h3>实时运行日志</h3>
            <span class="cc-log-cnt">${logs.length} 行</span>
          </div>
          <div class="body tight">
            <div class="cc-console" id="ccConsole">${ccLogHtml(logs)}</div>
          </div>
        </div>
      </div>
    `;

    const consoleEl = $('#ccConsole');
    if (consoleEl) consoleEl.scrollTop = consoleEl.scrollHeight;

    const refBtn = $('#ccRefresh');
    if (refBtn) refBtn.addEventListener('click', () => renderCollectCenter());
    const acctBtn = $('#ccAccts');
    if (acctBtn) acctBtn.addEventListener('click', () => openQimaiAccts());
    const startBtn = $('#ccStart');
    if (startBtn) startBtn.addEventListener('click', () => showCollectDialog());
    const stopBtn = $('#ccStop');
    if (stopBtn) stopBtn.addEventListener('click', () => stopQimaiCollect());
    $$('[data-cc-flt]', page).forEach((b) => b.addEventListener('click', () => {
      S.ccFilter = b.dataset.ccFlt || 'all';
      renderCollectCenter();
    }));

    if (S.tab === 'collect') {
      S.ccTimer = setTimeout(renderCollectCenter, d.running ? 3000 : 12000);
    }
  }

  /* ============================ 变更报告 ============================ */
  //
  // 这一页不是「Markdown 原文渲染器」，而是一张把所有 App 拉到一起的总表：
  //   · 按最后更新日期倒序（最新的在最前）
  //   · 主体 / 渠道 / 状态 / 变更类型 / 更新时间窗 / 关键词 六维筛选
  //   · 每行可展开，看该 App 的「更新内容」（变更明细 + 版本 + 下载）
  // 报告原文（Markdown）仍保留，放在右上角「报告原文」里，方便对外发。

  const CHANGE_META = {
    added: { cls: 'add', txt: '新增上架' },
    updated: { cls: 'upd', txt: '版本更新' },
    status: { cls: 'st', txt: '上下架' },
    renamed: { cls: 'rn', txt: '改名' },
    removed: { cls: 'rm', txt: '已消失' },
  };

  const appKeyOf = (a) => `${a.bundle_id || ''}@${a.market_id}`;

  /**
   * 「更新内容」推断（2026-09-24，乔哥要求）：把 diff 服务端给的 fields 逐字段翻成人话。
   * u = { app, old, fields:{release,version,logo,size,genres,desc} }
   */
  function changeDesc(u) {
    const parts = [];
    const f = (u && u.fields) || {};
    const mb = (n) => { const v = Number(n); return Number.isFinite(v) && v > 0 ? (v / 1024 / 1024).toFixed(1) + 'MB' : null; };
    if (f.version) parts.push(`版本 <s>${esc(u.old.version || '—')}</s> → <b>${esc(u.app.version || '—')}</b>`);
    if (f.logo) parts.push('图标更新（点图标看新旧对比）');
    if (f.desc) {
      // 简介是长文本，逐字比对没意义 —— 给字数变化，并悬停可看新旧原文摘要
      const od = String(u.old.description || '').trim();
      const nd = String(u.app.description || '').trim();
      const tip = `旧：${od.slice(0, 120)}${od.length > 120 ? '…' : ''}\n新：${nd.slice(0, 120)}${nd.length > 120 ? '…' : ''}`;
      parts.push(`简介更新<span class="desc-diff" title="${esc(tip)}">（${od.length} → ${nd.length} 字）</span>`);
    }
    if (f.genres) parts.push(`分类调整${(u.app.genres || []).length ? '（' + esc((u.app.genres || []).join('/')) + '）' : ''}`);
    if (f.size) {
      const a2 = mb(u.app.size); const b2 = mb(u.old.size);
      // 保留一位小数后可能「看起来没变」（如 1.24MB→1.21MB 都显示 1.2MB）；这时别硬报新旧值，
      // 否则页面上会出现「包体 1.2MB → 1.2MB」这种自我矛盾的文案。
      if (a2 && b2 && a2 !== b2) parts.push(`包体 <s>${b2}</s> → <b>${a2}</b>`);
      else parts.push('包体变化');
    }
    if (f.release && !f.version) parts.push(`更新日 <s>${fmtDate(u.old.last_release_date)}</s> → <b>${fmtDate(u.app.last_release_date)}</b>（版本号未变）`);
    return parts;
  }

  /** 把 diff 拍平成「App×渠道 → 变更数组」，供合并总表按行取用 */
  function buildChangeIndex() {
    const m = new Map();
    const add = (k, item) => {
      if (!k) return;
      if (!m.has(k)) m.set(k, []);
      m.get(k).push(item);
    };
    if (!S.diff || S.diff.isBaseline) return m;
    for (const d of S.diff.developers || []) {
      (d.added || []).forEach((a) => add(appKeyOf(a), { type: 'added', dev: d.name, app: a }));
      (d.updated || []).forEach((u) => add(appKeyOf(u.app), { type: 'updated', dev: d.name, app: u.app, old: u.old, fields: u.fields, desc: changeDesc(u) }));
      (d.statusChanged || []).forEach((s) => add(appKeyOf(s.app), { type: 'status', dev: d.name, app: s.app, from: s.from, to: s.to }));
      (d.renamed || []).forEach((r) => add(appKeyOf(r.app), { type: 'renamed', dev: d.name, app: r.app, from: r.from, to: r.to }));
      (d.removed || []).forEach((a) => add(appKeyOf(a), { type: 'removed', dev: d.name, app: a }));
    }
    return m;
  }

  /** 合并总表数据源：当前快照的全部 App + 本区间「已消失」的 App */
  function reportRows() {
    const idx = buildChangeIndex();
    const rows = allApps().map((a) => Object.assign({}, a, { _changes: idx.get(appKeyOf(a)) || [] }));
    if (S.diff && !S.diff.isBaseline) {
      for (const d of S.diff.developers || []) {
        for (const a of d.removed || []) {
          rows.push(Object.assign({}, a, { _dev: d.name, _changes: idx.get(appKeyOf(a)) || [] }));
        }
      }
    }
    return rows;
  }

  function filteredReportRows() {
    const f = S.rep;
    const baseDay = (S.snap && S.snap.date) || new Date().toISOString().slice(0, 10);
    const list = reportRows()
      .filter((a) => !f.dev || a._dev === f.dev)
      .filter((a) => !f.market || marketOf(a.market_id, a.market_name) === f.market)
      .filter((a) => !f.status || String(a.status_id) === f.status)
      .filter((a) => {
        if (!f.change) return true;
        if (f.change === 'changed') return a._changes.length > 0;
        if (f.change === 'none') return a._changes.length === 0;
        return a._changes.some((c) => c.type === f.change);
      })
      .filter((a) => {
        if (!f.days) return true;
        if (!a.last_release_date) return false;
        const diffDays = (new Date(baseDay + 'T00:00:00') - new Date(a.last_release_date + 'T00:00:00')) / 86400000;
        return diffDays <= Number(f.days);
      })
      .filter((a) => {
        if (!f.q) return true;
        const q = f.q.toLowerCase();
        return String(a.name || '').toLowerCase().indexOf(q) >= 0
          || String(a.bundle_id || '').toLowerCase().indexOf(q) >= 0
          || String(a.version || '').toLowerCase().indexOf(q) >= 0;
      });
    return sortList(list, 'rep', SORT_VAL);
  }

  function changeBadges(changes) {
    if (!changes || !changes.length) return '<span class="badge muted">无变更</span>';
    return changes.map((c) => {
      const m = CHANGE_META[c.type] || { cls: '', txt: c.type };
      return `<span class="badge ${m.cls}">${m.txt}</span>`;
    }).join(' ');
  }

  /** 展开行内容：更新内容 / 变更明细 + 版本与下载 */
  function changeDetail(a) {
    const cs = a._changes || [];
    const out = [];
    if (cs.length) {
      out.push(`<div class="dtl-hd">更新内容（${cs.length} 项）</div>`);
      out.push('<ul class="dtl-list">' + cs.map((c) => {
        const m = CHANGE_META[c.type] || { txt: c.type };
        let txt = `<b>${m.txt}</b>`;
        if (c.type === 'updated') {
          const parts = (c.desc && c.desc.length) ? c.desc : ['内容有变化'];
          txt += '：' + parts.join('；');
        }
        else if (c.type === 'status') txt += `：状态 <s>${esc(c.from)}</s> → <b>${esc(c.to)}</b>`;
        else if (c.type === 'renamed') txt += `：名称 <s>${esc(c.from)}</s> → <b>${esc(c.to)}</b>`;
        else if (c.type === 'added') txt += '：本对比区间内首次出现在监控清单';
        else if (c.type === 'removed') txt += '：本对比区间内从监控清单消失（当前快照已无此记录）';
        if (c.dev) txt += `<span class="dtl-dev">· ${esc(c.dev)}</span>`;
        return `<li>${txt}</li>`;
      }).join('') + '</ul>');
    } else {
      out.push('<div class="dtl-hd">更新内容</div><div class="dtl-none">该 App 在本对比区间内无变更。</div>');
    }
    out.push(`<div class="dtl-hd">版本与下载</div>
      <div class="dtl-grid">
        <div><span class="k">最新版本</span><span class="v">${esc(a.version || '—')}</span></div>
        <div><span class="k">最后更新</span><span class="v">${fmtDate(a.last_release_date)}</span></div>
        <div><span class="k">昨日下载</span><span class="v">${fmtNum(a.yesterday_download)}</span></div>
        <div><span class="k">近七日下载</span><span class="v">${fmtNum(a.download_7d)}</span></div>
        <div><span class="k">近30日均下载</span><span class="v">${fmtNum(a.download_avg30)}</span></div>
        <div><span class="k">所属主体</span><span class="v">${esc(a._dev || '—')}</span></div>
      </div>
      <div class="dtl-note">${srcShort()}数据未提供逐版本的「更新说明」原文，此处给出可核验的版本号与日期变化。</div>`);
    return out.join('');
  }

  function paintReport() {
    const tbody = $('#repBody');
    if (!tbody) return;
    const list = filteredReportRows();
    const cnt = $('#repCount');
    if (cnt) cnt.textContent = `命中 ${list.length} 条`;

    const { cur, pages, rows } = pageSlice(list, 'rep');
    // 展开行的 key 必须用「全局行号」，否则翻页后 index 从 0 重来，展开状态会串行
    const offset = (cur - 1) * PG_SIZE;

    tbody.innerHTML = rows.length ? rows.map((a, i) => {
      const k = appKeyOf(a) + '#' + (offset + i);
      const open = !!S.rep.open[k];
      const main = `<tr class="rep-row${open ? ' open' : ''}" data-rep="${esc(k)}" tabindex="0" role="button" aria-expanded="${open}">
        <td><div class="app-cell">${thumb(a)}
          <div><span class="app-name">${esc(a.name)}</span><div class="app-sub">${esc(a._dev || '')}</div></div>
        </div></td>
        <td><span class="mono">${esc(a.bundle_id || '—')}</span></td>
        <td><span class="market m${a.market_id}">${esc(a.market_name)}</span></td>
        <td>${a.status_id === 2 ? '<span class="badge on">在架</span>' : '<span class="badge off">' + esc(a.status_name) + '</span>'}</td>
        <td><span class="mono">${esc(a.version || '—')}</span></td>
        <td class="nowrap"><b>${fmtDate(a.last_release_date)}</b></td>
        <td class="num">${dlCell(a, 'download_7d')}</td>
        <td>${changeBadges(a._changes)}</td>
        <td class="rep-caret">${open ? '▾' : '▸'}</td>
      </tr>`;
      const detail = open
        ? `<tr class="rep-detail"><td colspan="9"><div class="dtl">${changeDetail(a)}</div></td></tr>`
        : '';
      return main + detail;
    }).join('') : `<tr><td colspan="9"><div class="empty">没有符合条件的记录</div></td></tr>`;

    const pager = $('#repPager');
    if (pager) pager.innerHTML = pagerHtml('rep', cur, pages, list.length);
  }

  async function renderReport(date) {
    const page = $('#page-report');
    const dates = (S.meta && S.meta.dates) || [];
    if (!dates.length) { page.innerHTML = emptyBox('📭', '暂无报告', '请先采集。'); return; }
    const d = date || S.reportDate || dates[dates.length - 1];
    S.reportDate = d;

    const devs = ((S.snap && S.snap.developers) || []).map((x) => x.name);
    const markets = orderMarkets(allApps().map((a) => marketOf(a.market_id, a.market_name)));
    const rows = reportRows();
    const changed = rows.filter((a) => a._changes.length).length;
    const base = (S.diff && !S.diff.isBaseline)
      ? `${fmtDate(S.diff.prevFile)} → ${fmtDate(S.diff.curFile)}`
      : '无对比基准（基线快照）';

    page.innerHTML = `<div class="page-head">
      <h1>变更报告</h1>
      <span class="desc">全部 App 合并总表 · 按最后更新日期倒序 · 可展开看更新内容</span>
      <span class="right">
        <select id="rDate">${dates.slice().reverse().map((x) => `<option value="${x}" ${x === d ? 'selected' : ''}>${x}</option>`).join('')}</select>
        <button class="btn sm" id="rToggleRaw">${S.repRaw ? '← 返回总表' : '报告原文'}</button>
        <button class="btn sm" id="rDownload">下载 .md</button>
      </span>
    </div>
    <div class="kpis kpis-3">
      <div class="kpi k2"><div class="label">合并后 App×渠道</div>
        <div class="val">${num(rows.length)}<small>条</small></div>
        <div class="foot">去重 App ${num(new Set(rows.map((a) => a.bundle_id).filter(Boolean)).size)} 个</div></div>
      <div class="kpi k4"><div class="label">本区间有变更</div>
        <div class="val">${num(changed)}<small>条</small></div>
        <div class="foot">${esc(base)}</div></div>
      <div class="kpi k3"><div class="label">本区间变更总数</div>
        <div class="val">${S.diff && !S.diff.isBaseline ? num(S.diff.total) : '—'}<small>处</small></div>
        <div class="foot">新增 / 更新 / 上下架 / 改名 / 消失</div></div>
    </div>`;

    if (S.repRaw) {
      page.insertAdjacentHTML('beforeend',
        '<div class="card"><div class="body"><div class="md" id="rBody"><div class="skeleton">加载中…</div></div></div></div>');
      try {
        const r = await api('/api/report?date=' + d + srcParam('&'));
        $('#rBody').innerHTML = md2html(r.markdown);
      } catch (e) { $('#rBody').innerHTML = `<div class="empty">${esc(e.message)}</div>`; }
    } else {
      page.insertAdjacentHTML('beforeend', `<div class="card">
        <div class="toolbar">
          <select id="pDev"><option value="">全部主体（${devs.length}）</option>
            ${devs.map((x) => `<option value="${esc(x)}" ${S.rep.dev === x ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select>
          <select id="pMarket"><option value="">全部渠道</option>
            ${markets.map((x) => `<option value="${esc(x)}" ${S.rep.market === x ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select>
          <select id="pStatus"><option value="">全部状态</option>
            <option value="2" ${S.rep.status === '2' ? 'selected' : ''}>在架</option>
            <option value="3" ${S.rep.status === '3' ? 'selected' : ''}>已下架</option></select>
          <select id="pChange"><option value="">全部变更</option>
            <option value="changed" ${S.rep.change === 'changed' ? 'selected' : ''}>仅有变更</option>
            <option value="added" ${S.rep.change === 'added' ? 'selected' : ''}>新增上架</option>
            <option value="updated" ${S.rep.change === 'updated' ? 'selected' : ''}>版本更新</option>
            <option value="status" ${S.rep.change === 'status' ? 'selected' : ''}>上下架变化</option>
            <option value="renamed" ${S.rep.change === 'renamed' ? 'selected' : ''}>名称变更</option>
            <option value="removed" ${S.rep.change === 'removed' ? 'selected' : ''}>已消失</option>
            <option value="none" ${S.rep.change === 'none' ? 'selected' : ''}>仅无变更</option></select>
          <select id="pDays"><option value="">全部时间</option>
            <option value="7" ${S.rep.days === '7' ? 'selected' : ''}>近 7 天更新</option>
            <option value="14" ${S.rep.days === '14' ? 'selected' : ''}>近 14 天更新</option>
            <option value="30" ${S.rep.days === '30' ? 'selected' : ''}>近 30 天更新</option>
            <option value="90" ${S.rep.days === '90' ? 'selected' : ''}>近 90 天更新</option></select>
          <input type="search" id="pQ" placeholder="搜索 App 名 / 包名 / 版本…" value="${esc(S.rep.q)}" style="width:200px">
          <button class="btn sm" id="pSort">最后更新 ${S.sort.rep.dir === 'desc' ? '↓ 新→旧' : '↑ 旧→新'}</button>
          <button class="btn sm" id="pReset">重置</button>
          <span class="spacer"></span>
          <span class="count" id="repCount"></span>
        </div>
        <div class="body tight"><div class="tbl-wrap"><table class="dt">
          <thead><tr>
            ${sortTh('rep', 'name', 'App')}
            ${sortTh('rep', 'bundle_id', '包名')}
            ${sortTh('rep', 'market', '渠道')}
            ${sortTh('rep', 'status', '状态')}
            ${sortTh('rep', 'version', '版本')}
            ${sortTh('rep', 'last_release_time', '最后更新')}
            ${sortTh('rep', 'download_7d', '近七日下载', 'num')}
            <th>本区间变更</th><th></th>
          </tr></thead>
          <tbody id="repBody"></tbody>
        </table></div>
        <div class="pager" id="repPager"></div></div>
      </div>`);
      paintReport();
    }

    $('#rDate').addEventListener('change', (e) => { S.rep.open = {}; renderReport(e.target.value); });
    $('#rToggleRaw').addEventListener('click', () => { S.repRaw = !S.repRaw; renderReport(d); });
    $('#rDownload').addEventListener('click', async () => {
      try {
        const r = await api('/api/report?date=' + d + srcParam('&'));
        const blob = new Blob([r.markdown], { type: 'text/markdown;charset=utf-8' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `竞品监控报告_${S.source}_${d}.md`;
        a.click();
        URL.revokeObjectURL(a.href);
      } catch (e) { toast('下载失败：' + e.message, 'err'); }
    });
  }

  function md2html(md) {
    const inline = (s) => esc(s)
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[^*])\*([^*]+)\*(?!\*)/g, '$1<em>$2</em>');

    const out = [];
    const lines = String(md).split(/\r?\n/);
    let i = 0;
    while (i < lines.length) {
      const ln = lines[i];
      if (/^\s*$/.test(ln)) { i++; continue; }
      if (/^---+$/.test(ln.trim())) { out.push('<hr>'); i++; continue; }
      let m;
      if ((m = ln.match(/^(#{1,4})\s+(.*)$/))) {
        const lv = Math.min(m[1].length, 4);
        out.push(`<h${lv}>${inline(m[2])}</h${lv}>`);
        i++; continue;
      }
      if (/^\s*\|/.test(ln) && i + 1 < lines.length && /^\s*\|[\s:|-]+\|/.test(lines[i + 1])) {
        const cells = (s) => s.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
        const head = cells(ln);
        i += 2;
        const rows = [];
        while (i < lines.length && /^\s*\|/.test(lines[i])) { rows.push(cells(lines[i])); i++; }
        out.push('<table><thead><tr>' + head.map((h) => `<th>${inline(h)}</th>`).join('') + '</tr></thead><tbody>' +
          rows.map((r) => '<tr>' + r.map((c) => `<td>${inline(c)}</td>`).join('') + '</tr>').join('') +
          '</tbody></table>');
        continue;
      }
      if (/^\s*[-*]\s+/.test(ln)) {
        const items = [];
        while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
          items.push('<li>' + inline(lines[i].replace(/^\s*[-*]\s+/, '')) + '</li>');
          i++;
        }
        out.push('<ul>' + items.join('') + '</ul>');
        continue;
      }
      out.push(`<p>${inline(ln)}</p>`);
      i++;
    }
    return out.join('\n');
  }

  /* ============================ 帮助 ============================ */
  function emptyBox(icon, title, desc) {
    return `<div class="card"><div class="body"><div class="empty">
      <div class="big">${ic('inbox')}</div><b>${esc(title)}</b><div style="margin-top:6px">${esc(desc)}</div>
    </div></div></div>`;
  }

  /* ============================ 数据加载 ============================ */
  let snapshotPending = null;
  let snapshotPendingKey = '';
  let snapshotRequest = 0;
  async function loadSnapshot(date, view) {
    const d = date || (S.meta && S.meta.latestDate);
    if (!d) { S.snap = null; return; }
    const mode = view || (['apps', 'projects', 'report'].includes(S.tab) ? 'slim' : 'overview');
    const key = d + ':' + mode;
    if (snapshotPending && snapshotPendingKey === key) return snapshotPending;
    const request = ++snapshotRequest;
    snapshotPendingKey = key;
    snapshotPending = api('/api/snapshot?date=' + encodeURIComponent(d) + (mode === 'overview' ? '&view=overview' : '') + srcParam('&'))
      .then((snap) => {
        if (request !== snapshotRequest) return;
        S.snap = snap;
        S.trends = null;
      }).catch(() => { if (request === snapshotRequest) S.snap = null; })
      .finally(() => { if (request === snapshotRequest) snapshotPending = null; });
    return snapshotPending;
  }
  let diffPending = null;
  let diffPendingKey = '';
  let diffRequest = 0;
  async function loadDiff(from, to, summary) {
    const dates = (S.meta && S.meta.dates) || [];
    to = to || S.changes.to || dates[dates.length - 1];
    if (!to) return;
    if (from === undefined) from = S.changes.from;
    if (from === undefined) { const index = dates.indexOf(to); from = index > 0 ? dates[index - 1] : 'none'; }
    const key = from + ':' + to + ':' + !!summary;
    if (diffPending && diffPendingKey === key) return diffPending;
    const request = ++diffRequest;
    diffPendingKey = key;
    S.diffLoading = true;
    const query = '?from=' + encodeURIComponent(from) + '&to=' + encodeURIComponent(to) + (summary ? '&summary=1' : '') + srcParam('&');
    diffPending = api('/api/diff' + query)
      .then((data) => { if (request === diffRequest) S.diff = data; })
      .catch(() => { if (request === diffRequest) S.diff = null; })
      .finally(() => { if (request === diffRequest) { S.diffLoading = false; diffPending = null; } });
    return diffPending;
  }

  function renderAll() {
    renderTop();
    if ((['apps', 'projects', 'report'].includes(S.tab) && S.snap && S.snap._view === 'overview')
      || (['changes', 'report'].includes(S.tab) && S.diffLoading && (!S.diff || S.diff._summary))) {
      $('#page-' + S.tab).innerHTML = '<div class="skeleton">正在加载本页数据…</div>';
      return;
    }
    if (S.tab === 'overview') renderOverview();
    else if (S.tab === 'apps') renderApps();
    else if (S.tab === 'projects') {
      if (!(S.proj.editing && $('#pjName'))) renderProjects();
    }
    else if (S.tab === 'changes') renderChanges();
    else if (S.tab === 'watch') {
      if (S._watchMeta !== S.meta) renderWatchlist();
      else refreshTask();
    }
    else if (S.tab === 'collect') renderCollectCenter();
    else if (S.tab === 'report') renderReport(S.reportDate);
  }

  /* ---- 访问口令界面（仅服务器部署时会用到）---- */
  function initGate() {
    const form = $('#gateForm');
    if (!form || form.dataset.bound === '1') return;
    form.dataset.bound = '1';
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const v = ($('#gateInput').value || '').trim();
      if (!v) return;
      setToken(v);
      try {
        await api('/api/meta');   // 校验口令
        document.cookie = 'cm_token=' + encodeURIComponent(v) + ';path=/;max-age=31536000';
        location.reload();
      } catch (err) {
        setToken('');
        const tip = $('#gateTip');
        if (tip) tip.textContent = '口令不正确，请重试';
        toast('口令不正确', 'err');
      }
    });
  }

  /* ============================ 启动 ============================ */
  async function boot() {
    // 支持「带口令的直达链接」：http://host:port/?t=<口令>
    // 便于自己收藏或临时分享；识别后立刻把口令从地址栏抹掉，避免留在浏览器历史。
    try {
      const qt = new URLSearchParams(location.search).get('t');
      if (qt) {
        setToken(qt.trim());
        history.replaceState(null, '', location.pathname + location.hash);
      }
    } catch (e) { /* ignore */ }

    initGate();
    document.title = '竞品监控平台 · 七麦数据';
    try {
      S.meta = await fetchMeta();
    } catch (e) {
      if (/口令/.test(e.message || '')) { setToken(''); needToken(); return; }
      document.body.innerHTML = '<div style="padding:60px;text-align:center;font:14px sans-serif;color:#64748b">' +
        '无法连接服务。<br>请确认服务已启动（<code>node server.js</code>）。</div>';
      return;
    }
    S.readonly = !!S.meta.readonly;
    if (S.readonly) document.body.classList.add('readonly');
    renderShareBar();
    const initialTab = (location.hash || '').replace('#', '');
    if (['overview', 'apps', 'projects', 'changes', 'watch', 'collect', 'report'].includes(initialTab)) S.tab = initialTab;
    await loadSnapshot();
    const diffReady = loadDiff(undefined, undefined, !['changes', 'report'].includes(S.tab));
    renderAll();
    diffReady.then(() => {
      if (S.tab === 'overview' || S.tab === 'changes' || S.tab === 'report') renderAll();
      else renderTop();
    });

    $$('.nav-item').forEach((el) => el.addEventListener('click', () => switchTab(el.dataset.tab)));
    const topCollect = $('#topCollect');
    if (topCollect) topCollect.addEventListener('click', showCollectDialog);
    const qmOptResume = $('#qmOptResume');
    if (qmOptResume) qmOptResume.addEventListener('click', () => startQimaiCollect('resume'));
    const qmOptProjects = $('#qmOptProjects');
    if (qmOptProjects) qmOptProjects.addEventListener('click', () => startQimaiCollect('projects'));
    const qmOptSlice = $('#qmOptSlice');
    if (qmOptSlice) qmOptSlice.addEventListener('click', () => startQimaiCollect('slice'));
    const qmOptDevs = $('#qmOptDevs');
    if (qmOptDevs) qmOptDevs.addEventListener('click', () => {
      const val = ($('#qmDevInput') && $('#qmDevInput').value || '').trim();
      startQimaiCollect('developers', { developers: val });
    });
    const qmStopBtn = $('#qmStopBtn');
    if (qmStopBtn) qmStopBtn.addEventListener('click', stopQimaiCollect);
    const topStop = $('#topStop');
    if (topStop) topStop.addEventListener('click', stopQimaiCollect);
    const topLogin = $('#topLogin');
    if (topLogin) topLogin.addEventListener('click', () => openQimaiAccts());
    const qmSwitchAcct = $('#qmCollectSwitchAcct');
    if (qmSwitchAcct) qmSwitchAcct.addEventListener('click', () => {
      closeModal($('#qimaiCollectModal'));
      openQimaiAccts();
    });
    const qmAcctAddForm = $('#qmAcctAddForm');
    if (qmAcctAddForm) qmAcctAddForm.addEventListener('submit', (e) => { e.preventDefault(); addQimaiAcct(); });
    const qmSettingsForm = $('#qmSettingsForm');
    if (qmSettingsForm) qmSettingsForm.addEventListener('submit', (e) => { e.preventDefault(); saveQimaiSettings(); });
    const qmClearIpCd = $('#qmClearIpCd');
    if (qmClearIpCd) qmClearIpCd.addEventListener('click', clearQimaiIpCooldown);
    const qmPwdForm = $('#qmPwdForm');
    if (qmPwdForm) qmPwdForm.addEventListener('submit', (e) => { e.preventDefault(); submitQimaiPwdLogin(); });
    const topAdd = $('#topAdd');
    if (topAdd) topAdd.addEventListener('click', () => {
      switchTab('watch');
      setTimeout(() => {
        const el = $('#wlBatch');
        if (el) { el.focus(); el.scrollIntoView({ block: 'center', behavior: 'smooth' }); }
      }, 80);
    });

    // 弹窗通用：点遮罩 / 关闭按钮 / Esc 关闭
    document.addEventListener('click', (e) => {
      if (e.target.classList && e.target.classList.contains('modal')) { closeModal(e.target); return; }
      const c = e.target.closest ? e.target.closest('[data-close]') : null;
      if (c) closeModal(c.closest('.modal'));
    });
    // role=button 的非原生元素：Enter / 空格等同点击
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const t = e.target;
      if (!t || !t.matches || !t.matches('[role="button"][tabindex]')) return;
      e.preventDefault();
      t.click();
    });

    // 事件委托：跳转按钮
    document.addEventListener('click', (e) => {
      const g = e.target.closest('[data-goto]');
      if (g) switchTab(g.dataset.goto);
      // 七麦账号池动态按钮
      const qAct = e.target.closest('[data-qm-activate]');
      if (qAct) { qimaiAcctAction({ action: 'activate', id: qAct.dataset.qmActivate }, '已切换当前七麦账号', qAct); return; }
      const qChk = e.target.closest('[data-qm-check]');
      if (qChk) { qimaiAcctAction({ action: 'check', id: qChk.dataset.qmCheck }, '', qChk); return; }
      const qRel = e.target.closest('[data-qm-relogin]');
      if (qRel) { qimaiAcctAction({ action: 'password-login', id: qRel.dataset.qmRelogin, use_saved: true }, '已用托管凭据重新登录七麦', qRel); return; }
      const qPwd = e.target.closest('[data-qm-pwd]');
      if (qPwd) { openQimaiPwdLogin(qPwd.dataset.qmPwd); return; }
      const qClr = e.target.closest('[data-qm-clear]');
      if (qClr) { qimaiAcctAction({ action: 'clear-limit', id: qClr.dataset.qmClear }, '已解除冷却状态', qClr); return; }
      const qDel = e.target.closest('[data-qm-del]');
      if (qDel) { delQimaiAcct(qDel.dataset.qmDel); return; }
    });

    // Esc：先关最上层弹窗，否则关图标放大层
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      const m = topModal();
      if (m) closeModal(m); else closeIconBox();
    });

    // 明细页筛选（筛选条件一变就回到第 1 页，否则会落在越界页码上）
    document.addEventListener('change', (e) => {
      const id = e.target.id;
      if (id === 'fDev') { S.filter.dev = e.target.value; S.page.apps = 1; paintApps(); }
      if (id === 'fMarket') { S.filter.market = e.target.value; S.page.apps = 1; paintApps(); }
      if (id === 'fStatus') { S.filter.status = e.target.value; S.page.apps = 1; paintApps(); }
      // 变更报告页（合并总表）筛选：改完只需重画表体，不整页重绘
      if (id === 'pDev') { S.rep.dev = e.target.value; S.page.rep = 1; paintReport(); }
      if (id === 'pMarket') { S.rep.market = e.target.value; S.page.rep = 1; paintReport(); }
      if (id === 'pStatus') { S.rep.status = e.target.value; S.page.rep = 1; paintReport(); }
      if (id === 'pChange') { S.rep.change = e.target.value; S.page.rep = 1; paintReport(); }
      if (id === 'pDays') { S.rep.days = e.target.value; S.page.rep = 1; paintReport(); }
      // 项目对比页：切换项目 / 渠道筛选（切换项目时清空曲线隐藏状态，避免 key 串到别的项目）
      if (id === 'pjPick') { S.proj.cur = e.target.value; S.proj.hidden = {}; S.proj.market = ''; renderProjects(); }
      if (id === 'pjMarket') { S.proj.market = e.target.value; renderProjects(); }
      if (id === 'cFrom' || id === 'cTo') {
        if (id === 'cFrom') S.changes.from = e.target.value;
        else { S.changes.to = e.target.value; S.changes.from = undefined; }
        const to = S.changes.to || (S.meta.dates.slice(-1)[0]);
        const i = S.meta.dates.indexOf(to);
        const f = S.changes.from !== undefined ? S.changes.from : (i > 0 ? S.meta.dates[i - 1] : 'none');
        loadDiff(f, to).then(() => { S.rep.open = {}; renderChanges(); renderTop(); renderReport(S.reportDate); });
      }
      // 变更中心扁平表筛选：只重画表体；筛选变化时渲染上限重置回 100
      if (id === 'chgType') { S.chg.type = e.target.value; S.chg.limit = 100; rerenderChangeTable(); }
      if (id === 'chgTag') { S.chg.tag = e.target.value; S.chg.limit = 100; rerenderChangeTable(); }
      if (id === 'chgMarket') { S.chg.market = e.target.value; S.chg.limit = 100; rerenderChangeTable(); }
      if (id === 'chgDev') { S.chg.dev = e.target.value; S.chg.limit = 100; rerenderChangeTable(); }
    });
    document.addEventListener('input', (e) => {
      if (e.target.id === 'fQ') {
        S.filter.q = e.target.value;
        S.page.apps = 1;
        paintApps();
      }
      if (e.target.id === 'chgQ') {
        S.chg.q = e.target.value;
        S.chg.limit = 100;
        clearTimeout(S.chgQTimer);
        S.chgQTimer = setTimeout(rerenderChangeTable, 180);
      }
      if (e.target.id === 'pQ') {
        S.rep.q = e.target.value;
        S.page.rep = 1;
        clearTimeout(S.repQTimer);
        S.repQTimer = setTimeout(paintReport, 180);
      }
    });
    document.addEventListener('click', (e) => {
      // 图标放大（变更中心）：点缩略图弹大图；图标更新过的行显示 旧→新 对比
      const ico = e.target.closest ? e.target.closest('img.chg-ico') : null;
      if (ico) { openIconBox(ico); return; }
      if (e.target.id === 'icoBox') { closeIconBox(); return; }
      if (e.target.id === 'chgMore') {   // 变更中心「显示更多」：按钮不触发 change，必须在 click 委托里
        S.chg.limit = (S.chg.limit || 100) + 200;
        rerenderChangeTable();
        return;
      }
      if (e.target.id === 'fReset') {
        S.filter = { dev: '', market: '', status: '', q: '' };
        S.page.apps = 1;
        renderApps();
      }
      if (e.target.id === 'appsExport') exportCsv();
      if (e.target.id === 'cReport') renderReport(S.changes.to || (S.meta.dates || []).slice(-1)[0]);
      // 变更报告：排序切换 / 重置 / 行展开
      if (e.target.id === 'pSort') {
        const s = S.sort.rep;
        // 已经是「最后更新」→ 反转方向；否则切回按最后更新倒序
        if (s.key === 'last_release_time') s.dir = s.dir === 'desc' ? 'asc' : 'desc';
        else { s.key = 'last_release_time'; s.dir = 'desc'; }
        e.target.textContent = `最后更新 ${s.dir === 'desc' ? '↓ 新→旧' : '↑ 旧→新'}`;
        S.page.rep = 1;
        paintReport();
      }
      if (e.target.id === 'pReset') {
        S.rep = { dev: '', market: '', status: '', change: '', days: '', q: '', sort: 'desc', open: {} };
        S.sort.rep = { key: 'last_release_time', dir: 'desc' };
        S.page.rep = 1;
        renderReport(S.reportDate);
      }
      // 表头点击排序（明细页 / 报告页共用，scope 由 data-sort-scope 区分）
      const sth = e.target.closest ? e.target.closest('[data-sort]') : null;
      if (sth) { setSort(sth.dataset.sortScope, sth.dataset.sort); return; }
      // 「下载量为什么有空」说明条展开 / 收起
      if (e.target.closest && e.target.closest('[data-dl-toggle]')) {
        S.dlNoteOpen = !S.dlNoteOpen;
        if (S.tab === 'apps') renderApps(); else renderOverview();
        return;
      }

      // ---- 项目对比页 ----
      if (e.target.id === 'pjNew') {
        S.proj.editing = true;
        S.proj.draft = { name: '', packages: [], markets: [], note: '' };
        renderProjects();
        return;
      }
      if (e.target.id === 'pjEdit') {
        const p = currentProject();
        S.proj.editing = true;
        // 复制一份再编辑：取消时不会污染已保存的项目
        S.proj.draft = p
          ? { id: p.id, name: p.name, packages: (p.packages || []).slice(), markets: (p.markets || []).slice(), note: p.note || '' }
          : { name: '', packages: [], markets: [], note: '' };
        renderProjects();
        return;
      }
      if (e.target.id === 'pjDel') {
        const p = currentProject();
        if (!p) return;
        askConfirm({ title: '删除项目「' + p.name + '」？', body: '只删这个分组，不影响监控主体与历史快照。', okText: '删除', danger: true }).then((yes) => yes && api('/api/projects' + srcParam('?'), {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'remove', id: p.id }),
        }).then(async () => {
          toast('已删除项目：' + p.name, 'ok');
          S.proj.cur = null;
          S.proj.hidden = {};
          S.meta = await fetchMeta();
          renderProjects();
          renderTop();
        })).catch((err) => toast(err.message, 'err'));
        return;
      }
      if (e.target.id === 'pjShowAll') { S.proj.hidden = {}; renderProjects(); return; }
      // 图例点击 = 隐藏/显示某条曲线（比重新筛选方便，适合线多的时候逐条比）
      const lg = e.target.closest ? e.target.closest('[data-lg]') : null;
      if (lg) {
        const k = lg.dataset.lg;
        S.proj.hidden[k] = !S.proj.hidden[k];
        renderProjects();
        return;
      }
      // 「采集异常」提示条展开 / 收起（总览与明细页共用）
      if (e.target.closest && e.target.closest('[data-notice-toggle]')) {
        S.noticeOpen = !S.noticeOpen;
        if (S.tab === 'apps') renderApps(); else renderOverview();
        return;
      }
      // 翻页（明细页 / 报告页共用同一套 data-pg 按钮）
      const pg = e.target.closest ? e.target.closest('[data-pg]') : null;
      if (pg && !pg.disabled) {
        const key = pg.dataset.pg;
        const n = Number(pg.dataset.pgN);
        if ((key === 'apps' || key === 'rep') && n >= 1 && S.page[key] !== n) {
          S.page[key] = n;
          if (key === 'apps') paintApps(); else paintReport();
          // 翻页后把表格滚回顶部，否则停在页面下方，看不到新一页内容
          const host = key === 'apps' ? $('#page-apps') : $('#page-report');
          if (host && host.scrollIntoView) host.scrollIntoView({ block: 'start', behavior: 'smooth' });
        }
        return;
      }
      const row = e.target.closest ? e.target.closest('[data-rep]') : null;
      if (row) {
        const k = row.dataset.rep;
        S.rep.open[k] = !S.rep.open[k];
        paintReport();
      }
    });

    const hash = (location.hash || '').replace('#', '');
    const valid = ['overview', 'apps', 'projects', 'changes', 'watch', 'collect', 'report'];
    switchTab(valid.indexOf(hash) >= 0 ? hash : 'overview');

    // 窗口尺寸变化会让 SVG 的 viewBox 与显示宽度不再等比（鼠标坐标映射会偏），
    // 因此防抖后重画一次项目页的图表
    let rzTimer = null;
    window.addEventListener('resize', () => {
      clearTimeout(rzTimer);
      rzTimer = setTimeout(() => { if (S.tab === 'projects') renderProjects(); }, 220);
    });

    refreshTask();
    pollProgress();
    if (!S.readonly) refreshQimaiLogin(false);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();

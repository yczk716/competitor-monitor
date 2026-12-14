const { isTrackedMarket } = require('./markets');
const keyOf = (a) => `${a.bundle_id}@${a.market_id}`;

// 渠道白名单：只跟踪 lib/markets.js 的 5 个安卓渠道（OPPO/vivo/华为/小米/荣耀）。
// 应用宝(7)/豌豆荚(10) 等一律剔除；历史快照不回改，读取时过滤，两侧同口径
// 对比才不会出现「渠道一砍、变更中心全是消失」的假象。
const notExcluded = (a) => isTrackedMarket(a && a.market_id);

function diffDev(cur, prev) {
  if (cur.stale || ['pending', 'collect_error', 'login_required', 'account_limited'].includes(cur.coverage)) {
    return { added: [], removed: [], updated: [], statusChanged: [], renamed: [] };
  }
  const cm = (cur.apps || []).filter(notExcluded);
  const pm = (prev ? prev.apps : []).filter(notExcluded);
  const om = new Map(pm.map((a) => [keyOf(a), a]));
  const nm = new Map(cm.map((a) => [keyOf(a), a]));
  const it = { added: [], removed: [], updated: [], statusChanged: [], renamed: [] };
  for (const [k, a] of nm) {
    const o = om.get(k);
    if (!o) { it.added.push(a); continue; }
    // 「更新内容」推断：把新旧两条记录逐字段比，前端据此生成人话描述。
    // description 是 2026-09-24 才开始采集的字段，旧快照没有 → undefined 不算变更，
    // 避免上线第一天全量误报「简介更新」。
    const fields = {};
    if (a.last_release_time !== o.last_release_time) fields.release = true;
    // 新版本号为空 = 今天补全没覆盖到（数据缺失），不是真的「版本回退」——不算变更
    if ((a.version || '') !== (o.version || '') && (a.version || '')) fields.version = true;
    if ((a.logo || '') !== (o.logo || '')) fields.logo = true;
    if (String(a.size || '') !== String(o.size || '')) fields.size = true;
    if (JSON.stringify(a.genres || []) !== JSON.stringify(o.genres || [])) fields.genres = true;
    // 简介：两侧都要有内容才比 —— 只有一侧有数据（某天没采到）不算「简介更新」，
    // 否则字段首次采集那天会全量误报（简介自 2026-09-28 起才入库）。
    const ad = String(a.description || '').trim();
    const od = String(o.description || '').trim();
    if (ad && od && ad !== od) fields.desc = true;
    if (Object.keys(fields).length) it.updated.push({ app: a, old: o, fields });
    if (a.status_id !== o.status_id) {
      it.statusChanged.push({ app: a, old: o, from: o.status_name, to: a.status_name });
    }
    if (a.name !== o.name) {
      it.renamed.push({ app: a, old: o, from: o.name, to: a.name });
    }
  }
  for (const [k, o] of om) if (!nm.has(k)) it.removed.push(o);
  return it;
}


module.exports = { diffDev };

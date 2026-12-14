/**
 * 05-report.js —— 对比最近两份快照，生成变更报告
 *
 * 输出：
 *   reports/YYYY-MM-DD.md   （人读）
 *   reports/latest.json     （机读，供后续接入）
 *
 * 变更类型：新增上架 / 版本更新 / 下架 / 重新上架 / 改名 / 消失
 */
const fs = require('fs');
const path = require('path');
const { diffDev } = require('../lib/diff');

const SOURCE = 'qimai';
const ROOT = path.resolve(__dirname, '..');
const SNAP_DIR = path.join(ROOT, 'data', 'snapshots-qimai');
const REP_DIR = path.join(ROOT, 'reports-qimai');
fs.mkdirSync(REP_DIR, { recursive: true });

const files = fs
  .readdirSync(SNAP_DIR)
  .filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f))
  .sort();

if (!files.length) {
  console.error('没有可用的快照，请先运行 scripts/07-qimai-collect.js');
  process.exit(1);
}

const curFile = files[files.length - 1];
const prevFile = files.length > 1 ? files[files.length - 2] : null;
const cur = JSON.parse(fs.readFileSync(path.join(SNAP_DIR, curFile), 'utf8'));
const prev = prevFile ? JSON.parse(fs.readFileSync(path.join(SNAP_DIR, prevFile), 'utf8')) : null;

const changes = {
  isBaseline: !prev,
  curFile,
  prevFile,
  developers: [],
};
let totalChanges = 0;

function diffDeveloper(dev, prevDev) {
  return { name: dev.name, developer_id: dev.developer_id, ...diffDev(dev, prevDev) };
}

if (prev) {
  for (const dev of cur.developers) {
    const pd = prev.developers.find((d) => d.developer_id === dev.developer_id);
    const item = diffDeveloper(dev, pd);
    const n = item.added.length + item.removed.length + item.updated.length + item.statusChanged.length + item.renamed.length;
    totalChanges += n;
    changes.developers.push(item);
  }
}

// ---------- 控制台摘要 ----------
const today = cur.date;
const incompleteDevs = cur.developers.filter((d) => d.stale || ['pending', 'collect_error', 'login_required', 'account_limited'].includes(d.coverage)).length;
console.log(`\n===== 竞品监控变更报告 ${today} =====`);
console.log(`对比基准: ${prevFile || '（无，首次建立基线）'}`);

const L = [];
L.push(`# 竞品监控变更报告 — ${today}`);
L.push('');
// 生成时间按北京时间渲染：报告是给人看的，UTC 时间会和标题日期对不上
const bjNow = new Date(Date.now() + 8 * 3600 * 1000).toISOString().replace('T', ' ').slice(0, 19);
L.push(`- 生成时间：${bjNow}（北京时间）`);
L.push(`- 数据源：七麦数据`);
L.push(`- 对比基准：${prevFile ? '`' + prevFile + '`' : '无（首次运行，建立基线）'}`);
L.push('');

if (incompleteDevs) {
  L.push(`> 本次 ${incompleteDevs} 家主体未取得新数据；这些主体不作确定性变更判断，概览可能沿用历史数据。`);
  L.push('');
}
if (!prev) {
  console.log('首次运行，建立基线。');
  L.push('## 基线已建立');
  L.push('');
  for (const dev of cur.developers) {
    L.push(`### ${dev.name}（\`${dev.developer_id}\`）`);
    L.push('');
    L.push(`- 监控条目：App×渠道 **${dev.summary.total_records}** 条`);
    L.push(`- 去重 App：**${dev.summary.unique_apps}** 个`);
    L.push(`- 在架 **${dev.summary.on_shelf}** / 已下架 **${dev.summary.off_shelf}**`);
    L.push('');
    L.push(renderTable(dev.apps));
    L.push('');
  }
} else {
  console.log(`共检测到 ${totalChanges} 处变更。`);
  for (const d of changes.developers) {
    const n = d.added.length + d.removed.length + d.updated.length + d.statusChanged.length + d.renamed.length;
    if (!n) continue;
    L.push(`## ${d.name}（\`${d.developer_id}\`） — ${n} 处变更`);
    L.push('');

    if (d.added.length) {
      console.log(`\n[${d.name}] 新增上架 ${d.added.length} 条`);
      d.added.forEach((a) => console.log(`   + ${a.name} | ${a.market_name} | ${a.last_release_date} | ${a.status_name}`));
      L.push(`### 🆕 新增上架（${d.added.length}）`);
      L.push('');
      L.push('| App | 包名 | 渠道 | 最后更新 | 状态 |');
      L.push('|---|---|---|---|---|');
      d.added.forEach((a) => L.push(`| ${a.name} | ${a.bundle_id} | ${a.market_name} | ${a.last_release_date} | ${a.status_name} |`));
      L.push('');
    }

    if (d.updated.length) {
      console.log(`\n[${d.name}] 内容更新 ${d.updated.length} 条`);
      d.updated.forEach((u) => console.log(`   ~ ${u.app.name} | ${u.app.market_name} | ${Object.keys(u.fields).join(', ')}`));
      L.push(`### 🔄 内容更新（${d.updated.length}）`);
      L.push('');
      L.push('| App | 渠道 | 变更项 | 原版本 / 更新日 | 新版本 / 更新日 |');
      L.push('|---|---|---|---|---|');
      const labels = { release: '更新时间', version: '版本', logo: '图标', size: '大小', genres: '分类', desc: '简介' };
      d.updated.forEach((u) => L.push(`| ${u.app.name} | ${u.app.market_name} | ${Object.keys(u.fields).map((k) => labels[k] || k).join('、')} | ${u.old.version || '—'} / ${u.old.last_release_date || '—'} | ${u.app.version || '—'} / ${u.app.last_release_date || '—'} |`));
      L.push('');
    }

    if (d.statusChanged.length) {
      console.log(`\n[${d.name}] 上下架变化 ${d.statusChanged.length} 条`);
      d.statusChanged.forEach((s) => console.log(`   * ${s.app.name} | ${s.app.market_name} | ${s.from} → ${s.to}`));
      L.push(`### ⚠️ 上下架变化（${d.statusChanged.length}）`);
      L.push('');
      L.push('| App | 渠道 | 原状态 | 新状态 |');
      L.push('|---|---|---|---|');
      d.statusChanged.forEach((s) => L.push(`| ${s.app.name} | ${s.app.market_name} | ${s.from} | ${s.to} |`));
      L.push('');
    }

    if (d.renamed.length) {
      console.log(`\n[${d.name}] 改名 ${d.renamed.length} 条`);
      d.renamed.forEach((r) => console.log(`   # ${r.app.market_name} | ${r.from} → ${r.to}`));
      L.push(`### ✏️ 名称变更（${d.renamed.length}）`);
      L.push('');
      L.push('| 渠道 | 原名 | 新名 |');
      L.push('|---|---|---|');
      d.renamed.forEach((r) => L.push(`| ${r.app.market_name} | ${r.from} | ${r.to} |`));
      L.push('');
    }

    if (d.removed.length) {
      console.log(`\n[${d.name}] 从清单消失 ${d.removed.length} 条`);
      d.removed.forEach((a) => console.log(`   - ${a.name} | ${a.market_name}`));
      L.push(`### 🗑️ 从清单消失（${d.removed.length}）`);
      L.push('');
      L.push('| App | 包名 | 渠道 | 上次状态 |');
      L.push('|---|---|---|---|');
      d.removed.forEach((a) => L.push(`| ${a.name} | ${a.bundle_id} | ${a.market_name} | ${a.status_name} |`));
      L.push('');
    }
  }
  if (!totalChanges) {
    console.log('今日无变更。');
    L.push(incompleteDevs ? '## 有效数据范围内未检测到变更' : '## 今日无变更');
    L.push('');
  }

  // 附：当前全量概览
  L.push('---');
  L.push('');
  L.push('## 当前全量概览');
  L.push('');
  for (const dev of cur.developers) {
    L.push(`### ${dev.name}`);
    L.push('');
    L.push(
      `App×渠道 **${dev.summary.total_records}** 条 · 去重 App **${dev.summary.unique_apps}** 个 · 在架 **${dev.summary.on_shelf}** / 已下架 **${dev.summary.off_shelf}**`
    );
    L.push('');
    const byMarket = {};
    dev.apps.forEach((a) => {
      byMarket[a.market_name] = byMarket[a.market_name] || { on: 0, off: 0 };
      if (a.status_id === 2) byMarket[a.market_name].on++;
      else byMarket[a.market_name].off++;
    });
    L.push('| 渠道 | 在架 | 已下架 | 合计 |');
    L.push('|---|---|---|---|');
    Object.keys(byMarket)
      .sort((a, b) => byMarket[b].on + byMarket[b].off - (byMarket[a].on + byMarket[a].off))
      .forEach((m) => {
        const v = byMarket[m];
        L.push(`| ${m} | ${v.on} | ${v.off} | ${v.on + v.off} |`);
      });
    L.push('');
  }
}

function renderTable(apps) {
  const lines = ['| App | 包名 | 渠道 | 分类 | 最后更新 | 状态 |', '|---|---|---|---|---|---|'];
  apps.slice(0, 200).forEach((a) => {
    lines.push(`| ${a.name} | ${a.bundle_id} | ${a.market_name} | ${(a.genres || []).join('/')} | ${a.last_release_date} | ${a.status_name} |`);
  });
  return lines.join('\n');
}

const outMd = path.join(REP_DIR, `${today}.md`);
fs.writeFileSync(outMd, L.join('\n'), 'utf8');
fs.writeFileSync(path.join(REP_DIR, 'latest.json'), JSON.stringify(changes, null, 2), 'utf8');
console.log('\n>>> 报告已生成: ' + outMd);

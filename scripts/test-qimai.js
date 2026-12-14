const test = require('node:test');
const assert = require('node:assert/strict');
const { QIMAI_MARKETS, MARKET_NAME, trackedApps, summarizeApps } = require('../lib/markets');
const { overviewSnapshot, slimSnapshot } = require('../lib/snapshot-view');
const credVault = require('../lib/cred-vault');

test('QIMAI_MARKETS contains OPPO, vivo, 华为, 小米 (excludes 荣耀)', () => {
  assert.deepEqual(QIMAI_MARKETS.map((m) => m.name), ['OPPO', 'vivo', '华为', '小米']);
  assert.equal(MARKET_NAME[5], 'OPPO');
});

test('overviewSnapshot & slimSnapshot compute latest samePubApp URL for Qimai', () => {
  const snap = {
    date: '2026-12-09',
    source: 'qimai',
    developers: [
      {
        name: '测试公司',
        developer_id: 'abc123',
        coverage: 'ok',
        page_url: 'https://www.qimai.cn/search/android/search/legacy',
        apps: [
          {
            name: '旧应用',
            bundle_id: 'com.test.old',
            market_id: 5,
            market_name: 'OPPO',
            status_id: 2,
            last_release_time: 1700000000,
            qimai_app_id: '111111',
          },
          {
            name: '新应用',
            bundle_id: 'com.test.new',
            market_id: 4,
            market_name: 'vivo',
            status_id: 2,
            last_release_time: 1730000000,
            qimai_app_id: '9255871',
            description: 'desc',
            download_trend: [1, 2, 3],
          },
        ],
      },
      {
        name: '待采集公司',
        developer_id: 'def456',
        coverage: 'pending',
        page_url: 'https://www.qimai.cn/search/android/search/pending',
        apps: [],
      },
    ],
  };

  const ov = overviewSnapshot(snap);
  assert.equal(ov.overview.records, 2);
  assert.equal(ov.overview.markets.length, 4);
  assert.equal(ov.developers[0].apps, undefined);
  assert.equal(ov.developers[0].page_url, 'https://www.qimai.cn/andapp/samePubApp/appid/9255871');
  assert.equal(ov.developers[1].page_url, '');

  const slim = slimSnapshot(snap);
  assert.equal(slim.developers[0].apps.length, 2);
  assert.equal(slim.developers[0].apps[1].description, undefined);
  assert.equal(slim.developers[0].apps[1].download_trend, undefined);
});

test('trackedApps and summarizeApps work consistently', () => {
  const apps = trackedApps([
    { bundle_id: 'a', market_id: 5, status_id: 2 },
    { bundle_id: 'a', market_id: 7, status_id: 2 }, // 应用宝会被过滤
    { bundle_id: 'b', market_id: 2, status_id: 3 },
  ]);
  const s = summarizeApps(apps);
  assert.deepEqual(s, { total_records: 2, unique_apps: 2, on_shelf: 1, off_shelf: 1 });
});

test('credVault maskUser masks phone and email cleanly', () => {
  assert.equal(credVault.maskUser('13800138000'), '138****8000');
  assert.equal(credVault.maskUser('alice@example.com'), 'al***@example.com');
});

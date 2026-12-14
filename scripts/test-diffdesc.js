// 简介更新守卫：与网页和日报使用同一套对比规则。
const { diffDev } = require('../lib/diff');

const base = (over) => Object.assign({ bundle_id: 'com.x', market_id: 5, name: 'A', status_id: 1, genres: [] }, over);
const run = (cur, prev) => diffDev({ apps: [base(cur)] }, { apps: [base(prev)] });
const has = (r, f) => !!(r.updated[0] && r.updated[0].fields[f]);

const cases = [
  ['旧侧无简介字段（27 日快照）→ 不报', base({ description: 'hello world' }), base({})],
  ['旧侧空字符串 → 不报', base({ description: 'hello' }), base({ description: '' })],
  ['新侧空字符串（数据缺失）→ 不报', base({ description: '' }), base({ description: 'hello' })],
  ['两侧都有且不同 → 报简介更新', base({ description: 'hello2' }), base({ description: 'hello1' })],
  ['两侧相同 → 不报', base({ description: 'same' }), base({ description: 'same' })],
  ['仅空白差异 → 不报', base({ description: 'abc ' }), base({ description: ' abc' })],
];
let fail = 0;
cases.forEach(([name, cur, prev], i) => {
  const expect = i === 3;
  const got = has(run(cur, prev), 'desc');
  const ok = got === expect;
  if (!ok) fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name} → desc=${got}（期望 ${expect}）`);
});
console.log(fail ? `\n${fail} 项失败` : '\n全部通过');
process.exit(fail ? 1 : 0);

// 저장소 순수 함수 테스트. 실행: node --test tests/
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  splitShards, readShards, weekKey, monthOfWeek, summarizeStats, applyStatsDelta, validateCustomTerm, parseAll,
} = require('../lib/store.js');
const { CATEGORIES } = require('../data/terms.js');

test('분할 저장: 큰 맵도 조각마다 8KB 미만, 다시 합치면 원래대로', () => {
  const map = {};
  for (let i = 0; i < 600; i++) map[`comprehensive-term-${i}`] = 1_800_000_000 + i;
  const shards = splitShards('vocab', map);
  assert.ok(Object.keys(shards).length > 1);
  for (const [k, v] of Object.entries(shards)) {
    const bytes = Buffer.byteLength(k) + Buffer.byteLength(JSON.stringify(v));
    assert.ok(bytes < 8192, `${k}: ${bytes}바이트`);
  }
  assert.deepEqual(readShards({ ...shards, other: { x: 1 } }, 'vocab'), map);
});

test('분할 저장: 빈 맵은 빈 조각 하나', () => {
  assert.deepEqual(splitShards('known', {}), { 'known#0': {} });
});

test('주 키는 그 주의 월요일', () => {
  assert.equal(weekKey(new Date(2026, 11, 4)), '2026-11-30'); // 금요일
  assert.equal(weekKey(new Date(2026, 10, 30)), '2026-11-30'); // 월요일
  assert.equal(weekKey(new Date(2026, 11, 6)), '2026-11-30'); // 일요일
  assert.equal(weekKey(new Date(2027, 0, 1)), '2026-12-28'); // 해를 넘기는 주
});

test('통계 합산: 횟수를 더하고 이번 주에 기록', () => {
  const now = new Date(2026, 11, 4);
  const { terms, weeks } = applyStatsDelta(
    { per: 2 },
    { '2026-11-30': { viewed: 1, articles: 1 } },
    { terms: { per: 1, pbr: 1 }, viewed: 2, articles: 1 },
    now,
  );
  assert.deepEqual(terms, { per: 3, pbr: 1 });
  assert.deepEqual(weeks['2026-11-30'], { viewed: 3, articles: 2 });
});

test('월을 걸치는 주는 목요일이 있는 달로 센다', () => {
  assert.equal(monthOfWeek('2026-11-30'), '2026-12'); // 목요일 12/3
  assert.equal(monthOfWeek('2026-11-23'), '2026-11');
  assert.equal(monthOfWeek('2026-12-28'), '2026-12'); // 목요일 12/31
  assert.equal(monthOfWeek('2027-01-04'), '2027-01');
});

test('통계 요약: 이번 주, 이번 달, TOP 10', () => {
  const statsTerms = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`t${i}`, i + 1]));
  statsTerms.zero = 0;
  const weeks = {
    '2026-11-16': { viewed: 5, articles: 2 }, // 11월
    '2026-11-23': { viewed: 3, articles: 1 }, // 11월
    '2026-11-30': { viewed: 4, articles: 2 }, // 12월로 셈
    '2026-12-07': { viewed: 1, articles: 1 },
  };
  const s = summarizeStats(statsTerms, weeks, new Date(2026, 11, 4));
  assert.deepEqual(s.week, { viewed: 4, articles: 2 });
  assert.deepEqual(s.month, { viewed: 5, articles: 3 });
  assert.equal(s.top.length, 10);
  assert.deepEqual(s.top[0], ['t11', 12]);
  assert.ok(!s.top.some(([id]) => id === 'zero'));
});

test('통계 요약: 기록이 없으면 0', () => {
  const s = summarizeStats({}, {}, new Date(2026, 11, 4));
  assert.deepEqual(s.week, { viewed: 0, articles: 0 });
  assert.deepEqual(s.month, { viewed: 0, articles: 0 });
  assert.deepEqual(s.top, []);
});

test('통계 합산: 최근 12주만 남긴다', () => {
  const weeks = {};
  for (let i = 0; i < 15; i++) {
    const d = new Date(2026, 0, 5 + i * 7);
    weeks[weekKey(d)] = { viewed: 1, articles: 1 };
  }
  const out = applyStatsDelta({}, weeks, { terms: {}, viewed: 1, articles: 0 }, new Date(2026, 11, 4));
  const keys = Object.keys(out.weeks).sort();
  assert.equal(keys.length, 12);
  assert.equal(keys.at(-1), '2026-11-30');
});

test('사용자 용어 검사: 정상 입력은 정리되어 돌아온다', () => {
  const t = validateCustomTerm(
    { term: '  밸류에이션   리레이팅 ', category: '주식', desc: '재평가', aliases: ['리레이팅', '리레이팅', ''] },
    CATEGORIES,
  );
  assert.equal(t.term, '밸류에이션 리레이팅');
  assert.deepEqual(t.aliases, ['리레이팅']);
  assert.match(t.id, /^u-/);
  assert.equal(t.custom, true);
});

test('사용자 용어 검사: 잘못된 입력은 거부', () => {
  const ok = { term: '테스트', category: '주식', desc: '뜻' };
  assert.throws(() => validateCustomTerm({ ...ok, term: 'A' }, CATEGORIES));
  assert.throws(() => validateCustomTerm({ ...ok, desc: ' ' }, CATEGORIES));
  assert.throws(() => validateCustomTerm({ ...ok, category: '코인' }, CATEGORIES));
  assert.throws(() => validateCustomTerm({ ...ok, desc: '가'.repeat(301) }, CATEGORIES));
});

test('사용자 용어 1개는 항목당 8KB 제한 안에 들어간다', () => {
  const t = validateCustomTerm(
    {
      term: '가'.repeat(30), category: '부동산·대출',
      desc: '가'.repeat(300), example: '가'.repeat(300), impact: '가'.repeat(300),
      aliases: Array.from({ length: 5 }, (_, i) => `${i}`.padEnd(30, '가')),
    },
    CATEGORIES,
  );
  const bytes = Buffer.byteLength(`custom_${t.id}`) + Buffer.byteLength(JSON.stringify(t));
  assert.ok(bytes < 8192, `${bytes}바이트`);
});

test('parseAll: 빈 저장소는 기본값', () => {
  const s = parseAll({});
  assert.deepEqual(s.settings, { enabled: true, mode: 'first' });
  assert.deepEqual(s.vocab, {});
  assert.deepEqual(s.customTerms, []);
});

test('parseAll: 분할 키와 사용자 용어를 모은다', () => {
  const s = parseAll({
    settings: { mode: 'all' },
    'vocab#0': { per: 1 },
    'vocab#1': { pbr: 2 },
    'known#0': { eps: 3 },
    'custom_u-b': { id: 'u-b', term: '나중', createdAt: 2 },
    'custom_u-a': { id: 'u-a', term: '먼저', createdAt: 1 },
  });
  assert.deepEqual(s.settings, { enabled: true, mode: 'all' });
  assert.deepEqual(s.vocab, { per: 1, pbr: 2 });
  assert.deepEqual(s.known, { eps: 3 });
  assert.deepEqual(s.customTerms.map((t) => t.id), ['u-a', 'u-b']);
});

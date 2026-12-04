// 사전 데이터 검사. 실행: node --test tests/
const test = require('node:test');
const assert = require('node:assert/strict');
const { CATEGORIES, TERMS } = require('../data/terms.js');

test('필수 필드가 모두 있다', () => {
  for (const t of TERMS) {
    for (const f of ['id', 'term', 'category', 'desc', 'example', 'impact']) {
      assert.ok(typeof t[f] === 'string' && t[f].trim(), `${t.id || t.term}: ${f} 없음`);
    }
  }
});

test('ID는 고유하고 영문 소문자·숫자·하이픈만 쓴다', () => {
  const seen = new Set();
  for (const t of TERMS) {
    assert.match(t.id, /^[a-z0-9-]+$/, t.id);
    assert.ok(!seen.has(t.id), `중복 ID: ${t.id}`);
    seen.add(t.id);
  }
});

test('분류는 6개 분야 중 하나', () => {
  for (const t of TERMS) assert.ok(CATEGORIES.includes(t.category), `${t.id}: ${t.category}`);
});

test('표기(대표 + 별칭)가 용어끼리 겹치지 않는다', () => {
  const owner = new Map();
  for (const t of TERMS) {
    for (const s of [t.term, ...(t.aliases || [])]) {
      assert.ok(!owner.has(s), `"${s}"가 ${owner.get(s)}와 ${t.id}에 중복`);
      owner.set(s, t.id);
    }
  }
});

test('exclude 단어는 실제로 그 용어 표기를 포함한다', () => {
  for (const t of TERMS) {
    for (const word of t.exclude || []) {
      const surfaces = [t.term, ...(t.aliases || [])];
      assert.ok(surfaces.some((s) => word.includes(s)), `${t.id}: "${word}"에 용어가 없음`);
    }
  }
});

test('투자 영향 문구에 매수·매도 권유 표현이 없다', () => {
  const banned = /(사세요|파세요|매수하세요|매도하세요|추천|꼭 사|반드시 사|지금이 기회)/;
  for (const t of TERMS) assert.doesNotMatch(t.impact, banned, t.id);
});

test('분야별 용어 수 (참고용 출력)', () => {
  const counts = Object.fromEntries(CATEGORIES.map((c) => [c, 0]));
  for (const t of TERMS) counts[t.category]++;
  console.log(`  총 ${TERMS.length}개`, counts);
  assert.ok(TERMS.length >= 300);
  for (const c of CATEGORIES) assert.ok(counts[c] >= 45, `${c}: ${counts[c]}개`);
});

// 실행: node --test tests/
const test = require('node:test');
const assert = require('node:assert/strict');
const { createMatcher } = require('../content/matcher.js');
const { TERMS } = require('../data/terms.js');

const matcher = createMatcher(TERMS);
const ids = (text, m = matcher) => m.findMatches(text).map((x) => x.id);
const texts = (text, m = matcher) => m.findMatches(text).map((x) => x.text);

test('기본 매칭: 한글 용어와 조사', () => {
  assert.deepEqual(ids('연준, 빅스텝 대신 베이비스텝'), ['fed', 'big-step', 'baby-step']);
  assert.deepEqual(ids('기준금리를 동결했다'), ['base-rate']);
});

test('영문 약어: 뒤에 한글 조사가 붙어도 매칭', () => {
  assert.deepEqual(ids('PER이 10배, PBR은 0.5배'), ['per', 'pbr']);
});

test('오탐: 다른 영단어 안의 약어는 무시', () => {
  assert.deepEqual(ids('PERSON, SUPERB, EPSON, FedEx'), []);
  assert.deepEqual(ids('일본 NISA 계좌'), []);
});

test('영문 약어: 숫자가 붙어도 무시하지만 복수형 s는 허용', () => {
  assert.deepEqual(ids('GDP2 코드'), []);
  assert.deepEqual(texts('미국 ETFs 시장'), ['ETF']);
});

test('영문 약어는 대소문자를 구분', () => {
  assert.deepEqual(ids('per share, the fed'), []);
});

test('오탐: 용어별 제외 단어 (복리후생 속 복리)', () => {
  assert.deepEqual(ids('복리후생 제도를 개선'), []);
  assert.deepEqual(ids('복리 효과를 누리려면'), ['compound']);
  assert.deepEqual(ids('복리후생과 복리 효과'), ['compound']);
  assert.deepEqual(ids('정부 성장주도 전략'), []);
  assert.deepEqual(ids('국채보상운동 기념'), []);
});

test('오탐: 2차 추가분의 제외 단어', () => {
  assert.deepEqual(ids('전세계 경제가 둔화'), []);
  assert.deepEqual(ids('전세 보증금을 돌려받다'), ['jeonse']);
  assert.deepEqual(ids('추경호 의원이 말했다'), []);
  assert.deepEqual(ids('정부가 추경 편성'), ['supplementary-budget']);
  assert.deepEqual(ids('관세청 발표'), []);
  assert.deepEqual(ids('레포츠 시설과 레포트 제출'), []);
  assert.deepEqual(ids('누적금액이 늘었다'), []);
});

test('오탐: 영문 약어가 회사·서비스 이름 안에 있으면 무시', () => {
  assert.deepEqual(ids('NAVER 주가, CBS 보도, ELSE 문'), []);
});

test('기호가 들어간 표기', () => {
  assert.deepEqual(ids('S&P 500 지수와 M&A 소식'), ['sp500', 'mna']);
  assert.deepEqual(ids('실업률 0.3%p 상승, 금리 0.25%포인트 인하'), ['unemployment', 'percent-point', 'percent-point']);
  assert.deepEqual(ids('EV/EBITDA 5배'), ['ev-ebitda']);
});

test('경제와 무관한 일상 문장에는 표시하지 않는다', () => {
  const sentences = [
    '오늘 날씨가 맑아서 친구와 저녁을 먹었다.',
    '주말에 가족과 함께 공원을 산책했다.',
    'PERSON OF THE YEAR 발표가 있었다.',
    '학교 축제에서 공연을 보고 사진을 찍었다.',
    '새로운 드라마가 이번 주에 첫 방송된다.',
  ];
  for (const s of sentences) assert.deepEqual(ids(s), [], s);
});

test('긴 용어 우선: 스트레스 DSR은 DSR보다 먼저 잡힌다', () => {
  assert.deepEqual(texts('스트레스 DSR 2단계 시행, DSR 40%'), ['스트레스 DSR', 'DSR']);
  // "환율 관찰대상국"이 "환율"보다 길어서 먼저 잡힌다
  assert.deepEqual(ids('환율 관찰대상국 지정'), ['monitoring-list']);
  assert.deepEqual(ids('원화 약세로 환율 상승'), ['weak-won', 'exchange-rate']);
});

test('공백 변형: 줄바꿈·NBSP·여러 칸 공백도 매칭', () => {
  assert.deepEqual(ids('엔캐리 트레이드 청산'), ['carry-trade']);
  assert.deepEqual(ids('캐리   트레이드'), ['carry-trade']);
  assert.deepEqual(ids('장단기\n금리 역전'), ['yield-curve-inversion']);
});

test('별칭은 대표 용어 ID로 매칭', () => {
  assert.deepEqual(ids('주가수익비율과 시총'), ['per', 'market-cap']);
});

test('위치 정보가 원문과 일치', () => {
  const text = '오늘 코스피는 순매수 우위';
  for (const m of matcher.findMatches(text)) {
    assert.equal(text.slice(m.start, m.end), m.text);
  }
});

test('excludeIds("알아요")로 지정한 용어는 제외', () => {
  const m = createMatcher(TERMS, { excludeIds: ['per'] });
  assert.deepEqual(ids('PER과 PBR', m), ['pbr']);
});

test('같은 표기가 여러 용어에 있으면 먼저 나온 용어가 이긴다', () => {
  const m = createMatcher([
    { id: 'a', term: '테스트' },
    { id: 'b', term: '테스트' },
  ]);
  assert.deepEqual(ids('테스트', m), ['a']);
});

test('빈 입력과 빈 사전', () => {
  assert.deepEqual(ids(''), []);
  assert.deepEqual(createMatcher([]).findMatches('PER'), []);
});

test('정규식 특수문자가 들어간 용어도 안전하게 매칭', () => {
  const m = createMatcher([{ id: 'x', term: 'S&P500(지수)' }]);
  assert.deepEqual(ids('미국 S&P500(지수) 상승', m), ['x']);
});

test('성능: 긴 기사 텍스트도 빠르게 처리', () => {
  const article = '연준이 FOMC에서 기준금리를 동결했다. 시장은 PER과 환율, 국채 금리를 주시했다. '.repeat(500);
  const t0 = performance.now();
  const found = matcher.findMatches(article);
  const ms = performance.now() - t0;
  assert.ok(found.length > 1000);
  assert.ok(ms < 100, `${ms.toFixed(1)}ms`);
});

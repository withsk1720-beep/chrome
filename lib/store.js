/**
 * 사용자 데이터 저장소 (chrome.storage.sync).
 *
 * 키 구성
 *  - settings          { enabled, mode }
 *  - vocab#N           { [termId]: 저장 시각(초) }    ─┐ 항목당 8KB 제한을 피하려고
 *  - known#N           { [termId]: 표시 시각(초) }     │ 크기에 따라 여러 키(#0, #1…)로 나눈다
 *  - stats_terms#N     { [termId]: 누적 마주침 횟수 } ─┘
 *  - stats_weeks       { [주 시작일 YYYY-MM-DD]: { viewed, articles } }  최근 12주만 유지
 *  - custom_<id>       사용자 추가 용어 1개 (용어마다 키 1개)
 *
 * 쓰기 정책
 *  - ★·알아요·설정·사용자 용어처럼 사용자가 직접 누르는 동작은 바로 쓴다 (빈도가 낮고 즉시 반영돼야 함).
 *  - 통계는 메모리에 모아 두었다가 30초마다 또는 탭을 떠날 때 한 번에 더한다.
 *
 * 순수 함수(분할, 주 계산, 통계 합산, 사용자 용어 검증)는 Node 테스트용으로 module.exports에도 올린다.
 */
(function (root) {
  'use strict';

  const SHARD_LIMIT = 7000; // 항목당 8,192바이트 제한에 여유를 둔 값 (ID는 ASCII라 글자 수 ≈ 바이트 수)
  const FLUSH_MS = 30_000;
  const MAX_CUSTOM = 100;
  const CUSTOM_WARN_AT = 90;
  const WEEKS_KEPT = 12;
  const CUSTOM_PREFIX = 'custom_';
  const DEFAULT_SETTINGS = Object.freeze({ enabled: true, mode: 'first' });
  const FIELD_LIMITS = { term: 30, alias: 30, desc: 300, example: 300, impact: 300 };

  // ───────────── 순수 함수 ─────────────

  /** { k: v } 맵을 SHARD_LIMIT 이하 크기의 조각들로 나눠 { 'prefix#0': {...}, ... } 로 돌려준다. */
  function splitShards(prefix, map) {
    const out = {};
    let chunk = {};
    let size = 2;
    let n = 0;
    for (const [k, v] of Object.entries(map)) {
      const s = JSON.stringify(k).length + JSON.stringify(v).length + 2;
      if (size + s > SHARD_LIMIT && Object.keys(chunk).length) {
        out[`${prefix}#${n++}`] = chunk;
        chunk = {};
        size = 2;
      }
      chunk[k] = v;
      size += s;
    }
    out[`${prefix}#${n}`] = chunk;
    return out;
  }

  function shardKeysOf(all, prefix) {
    return Object.keys(all).filter((k) => k.startsWith(prefix + '#'));
  }

  function readShards(all, prefix) {
    const merged = {};
    for (const k of shardKeysOf(all, prefix)) Object.assign(merged, all[k]);
    return merged;
  }

  function pad(n) {
    return String(n).padStart(2, '0');
  }

  function formatDate(d) {
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  /** 해당 날짜가 속한 주의 월요일 (로컬 시간, 'YYYY-MM-DD') */
  function weekKey(date = new Date()) {
    const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
    d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
    return formatDate(d);
  }

  /**
   * 모아 둔 통계 변화량을 저장된 값에 더한다.
   * @param {{terms: Object, viewed: number, articles: number}} delta
   */
  function applyStatsDelta(statsTerms, statsWeeks, delta, now = new Date()) {
    const terms = { ...statsTerms };
    for (const [id, n] of Object.entries(delta.terms)) terms[id] = (terms[id] || 0) + n;

    const weeks = { ...statsWeeks };
    if (delta.viewed || delta.articles) {
      const key = weekKey(now);
      const cur = weeks[key] || { viewed: 0, articles: 0 };
      weeks[key] = { viewed: cur.viewed + delta.viewed, articles: cur.articles + delta.articles };
    }
    // 최근 12주만 남긴다 (키가 날짜 문자열이라 정렬 = 시간순)
    const keys = Object.keys(weeks).sort();
    for (const k of keys.slice(0, Math.max(0, keys.length - WEEKS_KEPT))) delete weeks[k];
    return { terms, weeks };
  }

  /** 주(월요일 키)가 속한 달 'YYYY-MM'. 월을 걸치는 주는 목요일이 있는 달로 센다(ISO 주 규칙과 같음). */
  function monthOfWeek(key) {
    const [y, m, d] = key.split('-').map(Number);
    return formatDate(new Date(y, m - 1, d + 3)).slice(0, 7);
  }

  /**
   * 통계 탭에 보여줄 요약. 월별 학습량은 주별 요약을 합산해 계산한다.
   * @returns {{week: {viewed, articles}, month: {viewed, articles}, top: Array<[string, number]>}}
   */
  function summarizeStats(statsTerms, statsWeeks, now = new Date(), topN = 10) {
    const zero = () => ({ viewed: 0, articles: 0 });
    const week = { ...zero(), ...(statsWeeks[weekKey(now)] || {}) };
    const thisMonth = monthOfWeek(weekKey(now));
    const month = zero();
    for (const [key, v] of Object.entries(statsWeeks)) {
      if (monthOfWeek(key) !== thisMonth) continue;
      month.viewed += v.viewed || 0;
      month.articles += v.articles || 0;
    }
    const top = Object.entries(statsTerms)
      .filter(([, n]) => n > 0)
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, topN);
    return { week, month, top };
  }

  /**
   * 사용자 용어 입력을 검사하고 정리한다. 문제가 있으면 Error를 던진다.
   * @param {Array<string>} categories 허용 분류
   */
  function validateCustomTerm(input, categories) {
    const str = (v) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');
    const term = str(input.term);
    const desc = str(input.desc);
    const category = str(input.category);
    const example = str(input.example);
    const impact = str(input.impact);
    const aliases = [...new Set((input.aliases || []).map(str).filter(Boolean))];

    if (term.length < 2) throw new Error('용어는 2글자 이상 입력해 주세요.');
    if (term.length > FIELD_LIMITS.term) throw new Error(`용어는 ${FIELD_LIMITS.term}자 이내로 입력해 주세요.`);
    if (!desc) throw new Error('뜻을 입력해 주세요.');
    if (!categories.includes(category)) throw new Error('분류를 선택해 주세요.');
    for (const [f, v] of [['desc', desc], ['example', example], ['impact', impact]]) {
      if (v.length > FIELD_LIMITS[f]) throw new Error(`설명은 항목마다 ${FIELD_LIMITS[f]}자 이내로 입력해 주세요.`);
    }
    if (aliases.length > 5 || aliases.some((a) => a.length < 2 || a.length > FIELD_LIMITS.alias)) {
      throw new Error('다른 표기는 5개까지, 각각 2~30자로 입력해 주세요.');
    }

    return {
      id: input.id || `u-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`,
      term,
      aliases,
      category,
      desc,
      example,
      impact,
      custom: true,
      createdAt: input.createdAt || Math.floor(Date.now() / 1000),
    };
  }

  /** storage.sync.get(null) 결과를 앱에서 쓰는 모양으로 바꾼다. */
  function parseAll(all) {
    const customTerms = Object.keys(all)
      .filter((k) => k.startsWith(CUSTOM_PREFIX))
      .map((k) => all[k])
      .filter((t) => t && t.id && t.term)
      .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
    return {
      settings: { ...DEFAULT_SETTINGS, ...(all.settings || {}) },
      vocab: readShards(all, 'vocab'),
      known: readShards(all, 'known'),
      customTerms,
      statsTerms: readShards(all, 'stats_terms'),
      statsWeeks: all.stats_weeks || {},
    };
  }

  // ───────────── chrome.storage 연동 ─────────────

  const area = () => root.chrome.storage.sync;
  const nowSec = () => Math.floor(Date.now() / 1000);

  /** 확장을 다시 로드하면 기존 탭의 content script는 chrome API를 못 쓴다. 그때 조용히 멈추기 위한 확인. */
  function isAlive() {
    try {
      return !!(root.chrome && root.chrome.runtime && root.chrome.runtime.id);
    } catch {
      return false;
    }
  }

  async function getAll() {
    return area().get(null);
  }

  async function loadAll() {
    return parseAll(await getAll());
  }

  async function writeShards(prefix, map, all) {
    const next = splitShards(prefix, map);
    const stale = shardKeysOf(all, prefix).filter((k) => !(k in next));
    await area().set(next);
    if (stale.length) await area().remove(stale);
  }

  async function updateShardMap(prefix, fn) {
    const all = await getAll();
    const map = readShards(all, prefix);
    fn(map);
    await writeShards(prefix, map, all);
  }

  async function saveSettings(patch) {
    const { settings } = await area().get('settings');
    await area().set({ settings: { ...DEFAULT_SETTINGS, ...(settings || {}), ...patch } });
  }

  /** ★ 단어장 저장/해제 */
  function setSaved(id, on) {
    return updateShardMap('vocab', (m) => {
      if (on) m[id] = m[id] || nowSec();
      else delete m[id];
    });
  }

  /** "알아요" 표시/되돌리기 */
  function setKnown(id, on) {
    return updateShardMap('known', (m) => {
      if (on) m[id] = m[id] || nowSec();
      else delete m[id];
    });
  }

  async function saveCustomTerm(input) {
    const term = validateCustomTerm(input, root.EH.CATEGORIES);
    const all = await getAll();
    const key = CUSTOM_PREFIX + term.id;
    const count = Object.keys(all).filter((k) => k.startsWith(CUSTOM_PREFIX)).length;
    if (!(key in all) && count >= MAX_CUSTOM) {
      throw new Error(`직접 추가한 용어는 최대 ${MAX_CUSTOM}개까지 저장할 수 있습니다. JSON으로 내보낸 뒤 정리해 주세요.`);
    }
    await area().set({ [key]: term });
    return term;
  }

  async function deleteCustomTerm(id) {
    await area().remove(CUSTOM_PREFIX + id);
    await setSaved(id, false);
    await setKnown(id, false);
  }

  // ── 통계: 모아서 쓰기 ──
  let pending = { terms: {}, viewed: 0, articles: 0 };
  let flushTimer = null;

  function hasPending() {
    return pending.viewed > 0 || pending.articles > 0 || Object.keys(pending.terms).length > 0;
  }

  function scheduleFlush() {
    if (!flushTimer) flushTimer = setTimeout(flush, FLUSH_MS);
  }

  /** 기사에서 하이라이트된 용어들 (같은 기사 안에서는 1회씩 넘겨야 한다) */
  function recordEncounters(ids) {
    for (const id of ids) pending.terms[id] = (pending.terms[id] || 0) + 1;
    if (ids.length) scheduleFlush();
  }

  /** 툴팁을 1초 이상 본 용어 1개 */
  function recordView() {
    pending.viewed++;
    scheduleFlush();
  }

  /** 용어가 하나 이상 있는 기사 1건 */
  function recordArticle() {
    pending.articles++;
    scheduleFlush();
  }

  async function flush() {
    clearTimeout(flushTimer);
    flushTimer = null;
    if (!hasPending() || !isAlive()) return;
    const delta = pending;
    pending = { terms: {}, viewed: 0, articles: 0 };
    try {
      const all = await getAll();
      const { terms, weeks } = applyStatsDelta(readShards(all, 'stats_terms'), all.stats_weeks || {}, delta);
      await writeShards('stats_terms', terms, all);
      await area().set({ stats_weeks: weeks });
    } catch (err) {
      console.warn('[경제 용어] 통계 저장 실패', err);
    }
  }

  function onChange(callback) {
    root.chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName === 'sync' && isAlive()) callback(Object.keys(changes));
    });
  }

  async function getUsage() {
    const all = await getAll();
    const bytes = await area().getBytesInUse(null);
    const customCount = Object.keys(all).filter((k) => k.startsWith(CUSTOM_PREFIX)).length;
    return {
      bytes,
      quota: area().QUOTA_BYTES,
      customCount,
      customMax: MAX_CUSTOM,
      customNearLimit: customCount >= CUSTOM_WARN_AT,
    };
  }

  async function exportData() {
    await flush();
    return {
      app: '경제 용어 하이라이터',
      exportedAt: new Date().toISOString(),
      ...(await loadAll()),
    };
  }

  // 탭을 떠날 때 모아 둔 통계를 저장한다
  if (typeof document !== 'undefined' && typeof addEventListener === 'function') {
    addEventListener('pagehide', () => flush());
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flush();
    });
  }

  const helpers = {
    splitShards,
    readShards,
    weekKey,
    monthOfWeek,
    summarizeStats,
    applyStatsDelta,
    validateCustomTerm,
    parseAll,
    formatDate,
  };

  const EH = (root.EH = root.EH || {});
  EH.store = {
    DEFAULT_SETTINGS,
    MAX_CUSTOM,
    isAlive,
    loadAll,
    saveSettings,
    setSaved,
    setKnown,
    saveCustomTerm,
    deleteCustomTerm,
    recordEncounters,
    recordView,
    recordArticle,
    flush,
    onChange,
    getUsage,
    exportData,
    helpers,
  };

  if (typeof module === 'object' && module.exports) {
    module.exports = helpers;
  }
})(globalThis);

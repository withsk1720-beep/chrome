/**
 * "경제용어 사전" 탭: 공공데이터포털 오픈 API(기획재정부 경제용어)를 불러와 보여준다.
 *
 *  - 인증키는 ../setting.js 의 전역 상수 apiKey 에서 읽는다 (git에 올리지 않는 파일).
 *  - 전체 100여 개라 한 번에 받아 오고, 하루 동안 chrome.storage.local 에 캐시한다.
 *  - 글자는 모두 textContent 로 넣는다 (innerHTML 사용 안 함).
 */
(function () {
  'use strict';

  const ENDPOINT = 'https://api.odcloud.kr/api/15135135/v1/uddi:84929831-7e52-4f70-b79e-8e629e05796a';
  const CACHE_KEY = 'eh:apiDict';
  const CACHE_MS = 24 * 60 * 60 * 1000;

  const $ = (sel) => document.querySelector(sel);
  let items = [];

  function h(tag, props = {}, ...children) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (v == null || v === false) continue;
      if (k === 'className') node.className = v;
      else if (k === 'text') node.textContent = v;
      else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
      else node.setAttribute(k, v === true ? '' : String(v));
    }
    for (const c of children.flat()) if (c != null && c !== false) node.append(c);
    return node;
  }

  /** "총공급(總供給)" → { name: "총공급", hanja: "總供給" } */
  function splitName(raw) {
    const m = /^(.*?)\s*\(([^)]*)\)\s*$/.exec(raw || '');
    return m ? { name: m[1], hanja: m[2] } : { name: raw || '', hanja: '' };
  }

  async function fetchAll() {
    const key = typeof apiKey === 'string' ? apiKey.trim() : '';
    if (!key) throw new Error('setting.js 에 apiKey 가 없습니다.');

    const url = `${ENDPOINT}?page=1&perPage=1000&returnType=JSON&serviceKey=${encodeURIComponent(key)}`;
    const res = await fetch(url);
    if (res.status === 401) throw new Error('인증키가 올바르지 않습니다 (401). setting.js 의 apiKey 를 확인해 주세요.');
    if (!res.ok) throw new Error(`API 오류 (${res.status})`);
    const json = await res.json();

    return (json.data || [])
      .map((d) => ({ no: d['번호'], ...splitName(d['경제용어']), desc: d['용어설명'] || '' }))
      .sort((a, b) => a.name.localeCompare(b.name, 'ko'));
  }

  async function load(force = false) {
    if (!force) {
      const { [CACHE_KEY]: cached } = await chrome.storage.local.get(CACHE_KEY);
      if (cached && Date.now() - cached.at < CACHE_MS && cached.items?.length) {
        return { items: cached.items, at: cached.at };
      }
    }
    const fresh = await fetchAll();
    const at = Date.now();
    await chrome.storage.local.set({ [CACHE_KEY]: { at, items: fresh } });
    return { items: fresh, at };
  }

  function render() {
    const q = $('#dict-query').value.trim().toLowerCase();
    const shown = q
      ? items.filter((t) => [t.name, t.hanja, t.desc].some((s) => s.toLowerCase().includes(q)))
      : items;

    $('#dict-count').textContent = q ? `${shown.length} / ${items.length}개` : `${items.length}개`;
    $('#dict-list').replaceChildren(
      ...(shown.length
        ? shown.map((t) =>
            h(
              'article',
              { className: 'card' },
              h('div', { className: 'card-head' }, h('strong', { className: 'name', text: t.name }), t.hanja && h('span', { className: 'muted small', text: t.hanja })),
              h('p', { className: 'desc clamp', text: t.desc, title: '눌러서 전체 보기', onclick: (e) => e.currentTarget.classList.toggle('clamp') }),
            ),
          )
        : [h('p', { className: 'empty', text: '검색 결과가 없습니다.' })]),
    );
  }

  async function refresh(force) {
    const status = $('#dict-status');
    status.textContent = '불러오는 중…';
    $('#dict-reload').disabled = true;
    try {
      const data = await load(force);
      items = data.items;
      const t = new Date(data.at);
      status.textContent = `출처: 공공데이터포털 · 기획재정부 경제용어 (${t.toLocaleString('ko-KR', { dateStyle: 'short', timeStyle: 'short' })} 기준)`;
      render();
    } catch (err) {
      status.textContent = '';
      $('#dict-count').textContent = '';
      $('#dict-list').replaceChildren(h('p', { className: 'empty error', text: err?.message || String(err) }));
    } finally {
      $('#dict-reload').disabled = false;
    }
  }

  $('#dict-query').addEventListener('input', render);
  $('#dict-reload').addEventListener('click', () => refresh(true));
  refresh(false);
})();

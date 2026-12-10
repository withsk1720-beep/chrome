/**
 * "경제용어 사전" 탭: 공공데이터포털 오픈 API(기획재정부 경제용어)를 불러와 보여준다.
 *
 *  - 인증키는 ../setting.js 의 전역 상수 apiKey 에서 읽는다 (git에 올리지 않는 파일).
 *  - 전체 100여 개라 한 번에 받아 오고, 하루 동안 chrome.storage.local 에 캐시한다.
 *  - "+ 용어 추가"로 등록한 내 용어도 함께 보여 주며, 추가·수정·삭제하면 바로 반영한다.
 *  - 용어를 누르면 수정 창이 열린다.
 *      내 용어      → panel.js 의 용어 수정 창 (모든 항목)
 *      공공데이터 용어 → 원본은 그대로 두고 수정본을 chrome.storage.local(EDITS_KEY)에 번호별로 저장해 덮어 보여 준다.
 *  - 글자는 모두 textContent 로 넣는다 (innerHTML 사용 안 함).
 */
(function () {
  'use strict';

  const ENDPOINT = 'https://api.odcloud.kr/api/15135135/v1/uddi:84929831-7e52-4f70-b79e-8e629e05796a';
  const CACHE_KEY = 'eh:apiDict';
  const CACHE_MS = 24 * 60 * 60 * 1000;
  const EDITS_KEY = 'eh:dictEdits';

  const EH = globalThis.EH;
  const $ = (sel) => document.querySelector(sel);
  let items = [];
  /** 공공데이터 용어 번호 → { name, hanja, desc } 수정본 */
  let edits = {};
  let editingNo = null;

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

  /** "+ 용어 추가"로 직접 등록한 용어 (chrome.storage.sync). 같은 형태로 바꿔 API 용어와 함께 보여준다. */
  let custom = [];
  let apiError = '';

  async function loadCustom() {
    const { customTerms } = await EH.store.loadAll();
    custom = customTerms.map((t) => ({
      name: t.term,
      hanja: (t.aliases || []).join(', '),
      desc: t.desc,
      category: t.category,
      custom: true,
      raw: t,
    }));
  }

  async function loadEdits() {
    const { [EDITS_KEY]: saved } = await chrome.storage.local.get(EDITS_KEY);
    edits = saved || {};
  }

  /** 공공데이터 용어에 수정본을 덮어 화면용 항목을 만든다. */
  function withEdit(t) {
    const e = edits[t.no];
    return e ? { ...t, ...e, edited: true, orig: t } : t;
  }

  // ───────────── 수정 창 ─────────────

  function openEditor(t) {
    if (t.custom) {
      EH.openTermDialog?.(t.raw);
      return;
    }
    const form = $('#dict-form');
    editingNo = t.no;
    form.name.value = t.name;
    form.hanja.value = t.hanja || '';
    form.desc.value = t.desc;
    $('#dict-error').hidden = true;
    $('#dict-revert').hidden = !t.edited;
    $('#dict-dialog').showModal();
    form.desc.focus();
  }

  async function saveEdits() {
    await chrome.storage.local.set({ [EDITS_KEY]: edits });
    render();
  }

  async function submitEdit(e) {
    e.preventDefault();
    const form = e.currentTarget;
    const name = form.name.value.replace(/\s+/g, ' ').trim();
    const hanja = form.hanja.value.replace(/\s+/g, ' ').trim();
    const desc = form.desc.value.trim();
    if (!name || !desc) {
      const err = $('#dict-error');
      err.textContent = '용어와 설명을 입력해 주세요.';
      err.hidden = false;
      return;
    }
    const orig = items.find((t) => t.no === editingNo);
    if (orig && orig.name === name && (orig.hanja || '') === hanja && orig.desc === desc) delete edits[editingNo];
    else edits[editingNo] = { name, hanja, desc };
    await saveEdits();
    $('#dict-dialog').close();
  }

  async function revertEdit() {
    delete edits[editingNo];
    await saveEdits();
    $('#dict-dialog').close();
  }

  function card(t) {
    return h(
      'article',
      {
        className: t.custom ? 'card mine' : 'card',
        tabindex: '0',
        role: 'button',
        title: '눌러서 수정',
        onclick: () => openEditor(t),
        onkeydown: (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            openEditor(t);
          }
        },
      },
      h(
        'div',
        { className: 'card-head' },
        h('strong', { className: 'name', text: t.name }),
        t.hanja && h('span', { className: 'muted small', text: t.hanja }),
        t.custom && h('span', { className: 'badge mine', text: '내 용어' }),
        t.edited && h('span', { className: 'badge edited', text: '수정됨' }),
        t.category && h('span', { className: 'badge', text: t.category }),
      ),
      h('p', { className: 'desc clamp', text: t.desc }),
    );
  }

  function render() {
    const q = $('#dict-query').value.trim().toLowerCase();
    const all = [...custom, ...items.map(withEdit)].sort((a, b) => a.name.localeCompare(b.name, 'ko'));
    const shown = q ? all.filter((t) => [t.name, t.hanja, t.desc].some((s) => (s || '').toLowerCase().includes(q))) : all;

    const total = custom.length ? `${all.length}개 (내 용어 ${custom.length})` : `${all.length}개`;
    $('#dict-count').textContent = q ? `${shown.length} / ${total}` : total;
    $('#dict-list').replaceChildren(
      ...[
        apiError && h('p', { className: 'empty error', text: apiError }),
        ...(shown.length ? shown.map(card) : [!apiError && h('p', { className: 'empty', text: '검색 결과가 없습니다.' })]),
      ].filter(Boolean),
    );
  }

  async function refresh(force) {
    const status = $('#dict-status');
    status.textContent = '불러오는 중…';
    $('#dict-reload').disabled = true;
    try {
      const data = await load(force);
      items = data.items;
      apiError = '';
      const t = new Date(data.at);
      status.textContent = `출처: 공공데이터포털 · 기획재정부 경제용어 (${t.toLocaleString('ko-KR', { dateStyle: 'short', timeStyle: 'short' })} 기준)`;
    } catch (err) {
      // API가 안 돼도 내 용어는 보여준다
      apiError = err?.message || String(err);
      status.textContent = '';
    } finally {
      $('#dict-reload').disabled = false;
    }
    render();
  }

  $('#dict-query').addEventListener('input', render);
  $('#dict-reload').addEventListener('click', () => refresh(true));
  $('#dict-form').addEventListener('submit', (e) => submitEdit(e).catch((err) => {
    const el = $('#dict-error');
    el.textContent = err?.message || String(err);
    el.hidden = false;
  }));
  $('#dict-cancel').addEventListener('click', () => $('#dict-dialog').close());
  $('#dict-revert').addEventListener('click', () => revertEdit().catch(() => {}));

  // 용어를 추가·수정·삭제하면(이 패널이든 다른 기기 동기화든) 바로 다시 그린다
  EH.store.onChange((keys) => {
    if (keys.some((k) => k.startsWith('custom_'))) loadCustom().then(render).catch(() => {});
  });
  Promise.all([loadCustom(), loadEdits()])
    .catch(() => {})
    .then(() => refresh(false));
})();

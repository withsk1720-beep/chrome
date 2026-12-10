/**
 * 사이드 패널: 이 기사 · 단어장 · 통계 탭과 하단 설정.
 *
 *  - 저장 데이터가 바뀌면(이 패널, 툴팁, 다른 기기 동기화 어디서든) 전체를 다시 그린다.
 *  - "이 기사" 목록은 활성 탭의 content script에 직접 묻고, 이후 eh:found 메시지로 갱신한다.
 *  - 사용자 용어를 포함한 모든 글자는 textContent로 넣는다 (innerHTML 사용 안 함).
 */
(function () {
  'use strict';

  const EH = globalThis.EH;
  const { store } = EH;
  const { parseAll, summarizeStats, formatDate } = store.helpers;

  let state = parseAll({});
  let termIndex = new Map();
  let usage = null;
  let article = { tabId: null, ids: [], title: '', url: '', supported: false };
  /** 기사 URL → { status: 'loading' | 'done' | 'error', text } (패널이 열려 있는 동안만 기억) */
  const summaries = new Map();
  const ui = { tab: 'dict', query: '', category: '' };
  let editingId = null;
  let pendingDeleteId = null;

  const $ = (sel) => document.querySelector(sel);

  // ───────────── 작은 도우미 ─────────────

  /** h('div', { className, text, onclick, 'aria-x': ... }, ...children) */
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

  function toast(message) {
    const el = $('#toast');
    el.textContent = message;
    el.hidden = false;
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => (el.hidden = true), 3000);
  }

  /** 저장 동작을 실행하고 실패하면 알림을 띄운다. 화면 갱신은 storage 변경 이벤트가 맡는다. */
  function act(promise) {
    promise.catch((err) => toast(err?.message || String(err)));
  }

  function empty(message) {
    return h('p', { className: 'empty', text: message });
  }

  function rebuildIndex() {
    termIndex = new Map([...EH.TERMS, ...state.customTerms].map((t) => [t.id, t]));
  }

  function matchesFilter(term) {
    if (ui.category && term.category !== ui.category) return false;
    const q = ui.query.trim().toLowerCase();
    if (!q) return true;
    return [term.term, ...(term.aliases || []), term.desc].some((s) => s && s.toLowerCase().includes(q));
  }

  // ───────────── 카드와 버튼 ─────────────

  function saveButton(id) {
    const saved = id in state.vocab;
    return h('button', {
      type: 'button',
      className: saved ? 'btn star on' : 'btn star',
      'aria-pressed': String(saved),
      text: saved ? '★ 저장됨' : '☆ 저장',
      onclick: () => act(store.setSaved(id, !saved)),
    });
  }

  function knownButton(id) {
    return h('button', {
      type: 'button',
      className: 'btn',
      text: '알아요',
      title: '이 용어는 앞으로 밑줄을 긋지 않습니다',
      onclick: () => act(store.setKnown(id, true)),
    });
  }

  function termCard(term, actions) {
    const extra = [];
    if (term.example) extra.push(h('div', { className: 'sec' }, h('span', { className: 'label', text: '예시' }), h('p', { text: term.example })));
    if (term.impact) extra.push(h('div', { className: 'sec' }, h('span', { className: 'label', text: '투자에 미치는 영향' }), h('p', { text: term.impact })));

    return h(
      'article',
      { className: 'card' },
      h(
        'div',
        { className: 'card-head' },
        h('strong', { className: 'name', text: term.term }),
        h('span', { className: 'badge', text: term.category }),
        term.custom && h('span', { className: 'badge mine', text: '내 용어' }),
      ),
      h('p', { className: 'desc', text: term.desc }),
      extra.length > 0 && h('details', {}, h('summary', { text: '예시 · 투자 영향' }), extra),
      h('div', { className: 'actions' }, actions),
    );
  }

  function group(title, countText, body) {
    return h(
      'section',
      { className: 'group' },
      h('div', { className: 'group-head' }, h('h2', { text: title }), h('span', { className: 'muted small', text: countText })),
      body,
    );
  }

  // ───────────── 이 기사 ─────────────

  async function summarize() {
    const { tabId } = article;
    if (tabId == null) return;
    let page;
    try {
      page = await chrome.tabs.sendMessage(tabId, { type: 'eh:getArticle' });
    } catch {
      toast('기사 페이지를 새로고침한 뒤 다시 시도해 주세요.');
      return;
    }
    const url = page?.url || article.url;
    summaries.set(url, { status: 'loading', text: '' });
    renderArticle();
    try {
      const text = await EH.summarizeArticle(page);
      summaries.set(url, { status: 'done', text: page.truncated ? `${text}\n\n(기사가 길어 앞부분만 요약했습니다)` : text });
    } catch (err) {
      summaries.set(url, { status: 'error', text: err?.message || String(err) });
    }
    renderArticle();
  }

  /** "가나 ==다라== 마" → [텍스트, <mark>다라</mark>, 텍스트]. 짝이 안 맞는 == 는 지우고 글자만 남긴다. */
  function withMarks(text) {
    const parts = text.split('==');
    if (parts.length % 2 === 0) return [parts.join('')];
    return parts.map((p, i) => (i % 2 ? h('mark', { className: 'hl', text: p }) : p)).filter((p) => p !== '');
  }

  /** 요약 텍스트를 한 줄 요약 · 소제목 · 항목으로 나눠 그린다. 모든 글자는 textContent로 넣는다. */
  function summaryContent(text) {
    const nodes = [];
    let list = null;
    let section = '';
    for (const raw of text.split('\n')) {
      const line = raw.trim();
      if (!line) continue;
      const one = /^한\s*줄\s*요약\s*[:：]\s*(.*)$/.exec(line);
      const bullet = /^[•·\-*]\s*(.*)$/.exec(line);
      if (one) {
        list = null;
        nodes.push(h('p', { className: 'sum-lead' }, withMarks(one[1])));
      } else if (bullet) {
        if (!list) nodes.push((list = h('ul', { className: section === 'terms' ? 'sum-list terms' : 'sum-list' })));
        const body = bullet[1];
        const colon = section === 'terms' ? body.indexOf(':') : -1;
        list.append(
          colon > 0
            ? h('li', {}, h('strong', { className: 'sum-term', text: body.slice(0, colon) }), body.slice(colon).replace(/==/g, ''))
            : h('li', {}, withMarks(body)),
        );
      } else if (line.length <= 20 && !/[.。:：]$/.test(line)) {
        // "핵심 내용", "알아 둘 경제 용어" 같은 소제목
        list = null;
        section = /용어/.test(line) ? 'terms' : 'points';
        nodes.push(h('h3', { className: 'sum-head', text: line.replace(/==/g, '') }));
      } else {
        list = null;
        nodes.push(h('p', {}, withMarks(line)));
      }
    }
    return h('div', { className: 'summary-text' }, nodes);
  }

  function summaryBox() {
    const s = summaries.get(article.url);
    const loading = s?.status === 'loading';
    return h(
      'section',
      { className: 'summary' },
      h(
        'div',
        { className: 'view-head' },
        h('h2', { text: 'AI 기사 요약' }),
        h('button', {
          type: 'button',
          className: 'btn primary',
          disabled: loading,
          text: loading ? '요약하는 중…' : s ? '다시 요약' : '요약하기',
          onclick: () => summarize(),
        }),
      ),
      s?.status === 'done' && summaryContent(s.text),
      s?.status === 'error' && h('p', { className: 'error', role: 'alert', text: s.text }),
      s?.status === 'done' && h('p', { className: 'muted small', text: 'Claude가 만든 요약입니다. 중요한 내용은 기사 원문으로 확인하세요.' }),
    );
  }

  function renderArticle() {
    const view = $('#view-article');
    let content;
    if (!article.supported) {
      content = empty('지원하는 뉴스 사이트의 기사를 열면, 기사 요약과 기사에서 찾은 용어가 여기에 표시됩니다.');
    } else {
      const terms = article.ids.map((id) => termIndex.get(id)).filter(Boolean);
      content = [
        h('p', { className: 'page-title', text: article.title }),
        summaryBox(),
        !state.settings.enabled
          ? empty('하이라이트가 꺼져 있습니다. 아래 설정에서 켜 주세요.')
          : terms.length
            ? [h('div', { className: 'view-head' }, h('h2', { text: `찾은 용어 ${terms.length}개` })), terms.map((t) => termCard(t, [saveButton(t.id), knownButton(t.id)]))]
            : empty('이 페이지에서 찾은 용어가 없습니다.'),
      ];
    }
    view.replaceChildren(...[content].flat(Infinity).filter(Boolean));
  }

  // ───────────── 단어장 ─────────────

  function deleteCustomButton(term) {
    const confirming = pendingDeleteId === term.id;
    return h('button', {
      type: 'button',
      className: confirming ? 'btn danger confirm' : 'btn danger',
      text: confirming ? '정말 삭제' : '삭제',
      onclick: () => {
        if (!confirming) {
          pendingDeleteId = term.id;
          renderVocab();
          return;
        }
        pendingDeleteId = null;
        act(store.deleteCustomTerm(term.id));
      },
    });
  }

  function renderVocab() {
    const saved = Object.entries(state.vocab)
      .sort((a, b) => b[1] - a[1])
      .map(([id]) => termIndex.get(id))
      .filter(Boolean)
      .filter(matchesFilter);

    const known = Object.entries(state.known)
      .sort((a, b) => b[1] - a[1])
      .map(([id]) => termIndex.get(id))
      .filter(Boolean)
      .filter(matchesFilter);

    const custom = state.customTerms.filter(matchesFilter);
    const filtering = !!(ui.query.trim() || ui.category);
    const noneMsg = (base) => (filtering ? '조건에 맞는 용어가 없습니다.' : base);

    const savedBody = saved.length
      ? saved.map((t) =>
          termCard(t, [
            h('button', { type: 'button', className: 'btn', text: '단어장에서 삭제', onclick: () => act(store.setSaved(t.id, false)) }),
            knownButton(t.id),
          ]),
        )
      : empty(noneMsg('툴팁이나 "이 기사" 탭의 ☆ 버튼으로 용어를 저장해 보세요.'));

    const knownBody = known.length
      ? h(
          'ul',
          { className: 'rows' },
          known.map((t) =>
            h(
              'li',
              {},
              h('strong', { className: 'grow', text: t.term }),
              h('span', { className: 'badge', text: t.category }),
              h('button', { type: 'button', className: 'btn', text: '되돌리기', onclick: () => act(store.setKnown(t.id, false)) }),
            ),
          ),
        )
      : empty(noneMsg('"알아요"로 표시한 용어는 기사에서 밑줄이 사라지고 여기에 모입니다.'));

    const customBody = [
      usage?.customNearLimit &&
        h('p', { className: 'notice', text: `직접 추가한 용어가 ${usage.customCount}개입니다. 최대 ${usage.customMax}개까지 저장되니 엑셀로 내보내 백업해 두세요.` }),
      custom.length
        ? custom.map((t) =>
            termCard(t, [
              saveButton(t.id),
              h('button', { type: 'button', className: 'btn', text: '수정', onclick: () => openTermDialog(t) }),
              deleteCustomButton(t),
            ]),
          )
        : empty(noneMsg('사전에 없는 용어는 아래 "+ 용어 추가"로 직접 등록할 수 있습니다.')),
    ];

    $('#vocab-lists').replaceChildren(
      group('저장한 용어', `${saved.length}개`, savedBody),
      group('알아요 처리한 용어', `${known.length}개`, knownBody),
      group('내가 추가한 용어', `${state.customTerms.length} / ${store.MAX_CUSTOM}`, customBody),
    );
  }

  // ───────────── 통계 ─────────────

  function tile(label, value, unit) {
    return h('div', { className: 'tile' }, h('div', { className: 'k', text: label }), h('div', { className: 'v' }, String(value), h('small', { text: unit })));
  }

  function renderStats() {
    const { week, month, top } = summarizeStats(state.statsTerms, state.statsWeeks);
    const rows = top.map(([id, n]) => [termIndex.get(id), n]).filter(([t]) => t);
    const max = rows.length ? rows[0][1] : 1;

    const rank = rows.length
      ? h(
          'ol',
          { className: 'rank' },
          rows.map(([t, n], i) =>
            h(
              'li',
              {},
              h('span', { className: 'no', text: String(i + 1) }),
              h('strong', { text: t.term }),
              h('span', { className: 'count', text: `${n}회` }),
              h('div', { className: 'bar', 'aria-hidden': 'true' }, h('span', { style: `width: ${Math.max(4, Math.round((n / max) * 100))}%` })),
            ),
          ),
        )
      : empty('지원 사이트에서 기사를 읽으면 많이 마주친 용어가 여기에 쌓입니다.');

    $('#view-stats').replaceChildren(
      h('h2', { text: '이번 주' }),
      h('div', { className: 'tiles' }, tile('확인한 용어', week.viewed, '개'), tile('읽은 기사', week.articles, '건')),
      h('h2', { text: '이번 달' }),
      h('div', { className: 'tiles' }, tile('확인한 용어', month.viewed, '개'), tile('읽은 기사', month.articles, '건')),
      group('많이 마주친 용어 TOP 10', '', rank),
      h('p', {
        className: 'stats-note muted small',
        text: '확인한 용어는 툴팁을 1초 이상 본 횟수입니다(기사마다 용어당 1회). 통계는 30초마다 모아서 저장하므로 조금 늦게 반영될 수 있습니다.',
      }),
    );
  }

  // ───────────── 설정 ─────────────

  function renderSettings() {
    $('#set-enabled').checked = !!state.settings.enabled;
    $('#set-mode').value = state.settings.mode;
    $('#set-mode').disabled = !state.settings.enabled;
    if (usage) {
      const kb = (n) => (n / 1024).toFixed(1);
      $('#usage').textContent = `저장 공간 ${kb(usage.bytes)}KB / ${kb(usage.quota)}KB · 내 용어 ${usage.customCount} / ${usage.customMax}`;
    }
  }

  function render() {
    renderArticle();
    renderVocab();
    renderStats();
    renderSettings();
  }

  // ───────────── 용어 추가·수정 ─────────────

  const norm = (s) => s.replace(/\s+/g, ' ').trim();

  /** 같은 표기가 기본 사전이나 다른 사용자 용어에 이미 있으면 그 정보를 돌려준다. */
  function findSurfaceConflict(surfaces, selfId) {
    const wanted = new Set(surfaces.map(norm));
    for (const t of [...EH.TERMS, ...state.customTerms]) {
      if (t.id === selfId) continue;
      for (const s of [t.term, ...(t.aliases || [])]) {
        if (wanted.has(norm(s))) return { surface: norm(s), owner: t };
      }
    }
    return null;
  }

  function openTermDialog(term = null) {
    const form = $('#term-form');
    form.reset();
    editingId = term ? term.id : null;
    $('#term-dialog-title').textContent = term ? '용어 수정' : '용어 추가';
    $('#term-error').hidden = true;
    if (term) {
      form.term.value = term.term;
      form.aliases.value = (term.aliases || []).join(', ');
      form.category.value = term.category;
      form.desc.value = term.desc;
      form.example.value = term.example || '';
      form.impact.value = term.impact || '';
    }
    const limit = $('#term-limit');
    if (!term && usage?.customNearLimit) {
      limit.textContent = `직접 추가한 용어가 ${usage.customCount}/${usage.customMax}개입니다. 엑셀로 내보내 백업해 두세요.`;
      limit.hidden = false;
    } else {
      limit.hidden = true;
    }
    $('#term-dialog').showModal();
    form.term.focus();
  }

  async function submitTerm(e) {
    e.preventDefault();
    const form = e.currentTarget;
    const showError = (msg) => {
      const el = $('#term-error');
      el.textContent = msg;
      el.hidden = false;
    };

    const input = {
      id: editingId || undefined,
      createdAt: editingId ? termIndex.get(editingId)?.createdAt : undefined,
      term: form.term.value,
      aliases: form.aliases.value.split(/[,，]/),
      category: form.category.value,
      desc: form.desc.value,
      example: form.example.value,
      impact: form.impact.value,
    };

    const conflict = findSurfaceConflict([input.term, ...input.aliases].filter((s) => norm(s)), editingId);
    if (conflict) {
      const where = conflict.owner.custom ? '내가 추가한 용어' : '기본 사전';
      return showError(`"${conflict.surface}"는 이미 ${where}의 "${conflict.owner.term}"에 있습니다.`);
    }

    try {
      await store.saveCustomTerm(input);
      $('#term-dialog').close();
      toast(editingId ? '수정했습니다.' : '추가했습니다. 열려 있는 기사에도 바로 밑줄이 표시됩니다.');
    } catch (err) {
      showError(err?.message || String(err));
    }
  }

  // ───────────── 내보내기 ─────────────

  /** 저장한 단어장(시트 1)과 내가 추가한 용어(시트 2, 백업용)를 .xlsx로 내려받는다. */
  function exportXlsx() {
    const day = (sec) => (sec ? formatDate(new Date(sec * 1000)) : '');
    const termCells = (t) => [t.term, (t.aliases || []).join(', '), t.category, t.desc, t.example || '', t.impact || ''];
    const termColumns = [
      { header: '용어', width: 18 },
      { header: '다른 표기', width: 16 },
      { header: '분류', width: 11 },
      { header: '쉬운 뜻', width: 60 },
      { header: '예시', width: 40 },
      { header: '투자에 미치는 영향', width: 40 },
    ];

    const saved = Object.entries(state.vocab)
      .sort((a, b) => b[1] - a[1])
      .map(([id, at]) => [termIndex.get(id), at])
      .filter(([t]) => t);

    const bytes = EH.xlsx.buildXlsx([
      {
        name: '저장한 용어',
        columns: [...termColumns, { header: '구분', width: 9 }, { header: '저장일', width: 12 }],
        rows: saved.map(([t, at]) => [...termCells(t), t.custom ? '내 용어' : '기본 사전', day(at)]),
      },
      {
        name: '내가 추가한 용어',
        columns: [...termColumns, { header: '추가일', width: 12 }],
        rows: state.customTerms.map((t) => [...termCells(t), day(t.createdAt)]),
      },
    ]);

    const blob = new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    const url = URL.createObjectURL(blob);
    const a = h('a', { href: url, download: `경제용어_단어장_${formatDate(new Date())}.xlsx` });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  // ───────────── 확장 새로고침 ─────────────

  /** 보고 있던 탭 ID를 남겨 두고 확장을 다시 불러온다. 탭 새로고침은 다시 시작한 background.js가 맡는다. */
  async function reloadExtension() {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    await chrome.storage.local.set({ 'eh:reloadTabId': tab?.id ?? null });
    chrome.runtime.reload();
  }

  // ───────────── 데이터 불러오기 ─────────────

  async function reloadState() {
    state = await store.loadAll();
    usage = await store.getUsage();
    rebuildIndex();
    render();
  }

  async function loadArticle() {
    let next = { tabId: null, ids: [], title: '', url: '', supported: false };
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (tab?.id != null) {
        next.tabId = tab.id;
        // 지원 사이트가 아니면 content script가 없어 오류가 난다 → supported: false
        const res = await chrome.tabs.sendMessage(tab.id, { type: 'eh:getFound' });
        if (res) next = { tabId: tab.id, ids: res.ids || [], title: res.title || '', url: res.url || '', supported: true };
      }
    } catch {
      /* 지원하지 않는 페이지 */
    }
    article = next;
    renderArticle();
  }

  // ───────────── 이벤트 연결 ─────────────

  function selectTab(name) {
    ui.tab = name;
    for (const btn of document.querySelectorAll('.tabs [role="tab"]')) {
      const on = btn.dataset.tab === name;
      btn.setAttribute('aria-selected', String(on));
      $(`#view-${btn.dataset.tab}`).hidden = !on;
    }
  }

  function init() {
    // 분류 선택지 채우기
    for (const c of EH.CATEGORIES) {
      $('#vocab-category').append(h('option', { value: c, text: c }));
      $('#term-form').category.append(h('option', { value: c, text: c }));
    }

    for (const btn of document.querySelectorAll('.tabs [role="tab"]')) {
      btn.addEventListener('click', () => selectTab(btn.dataset.tab));
    }

    $('#vocab-query').addEventListener('input', (e) => {
      ui.query = e.target.value;
      renderVocab();
    });
    $('#vocab-category').addEventListener('change', (e) => {
      ui.category = e.target.value;
      renderVocab();
    });

    $('#set-enabled').addEventListener('change', (e) => act(store.saveSettings({ enabled: e.target.checked })));
    $('#set-mode').addEventListener('change', (e) => act(store.saveSettings({ mode: e.target.value })));
    $('#btn-add').addEventListener('click', () => openTermDialog());
    EH.openTermDialog = openTermDialog; // 용어 사전 탭(dict.js)에서 내 용어를 누르면 이 창으로 수정한다
    $('#btn-export').addEventListener('click', () => {
      try {
        exportXlsx();
      } catch (err) {
        toast(err?.message || String(err));
      }
    });
    $('#btn-reload').addEventListener('click', () => act(reloadExtension()));
    $('#term-form').addEventListener('submit', submitTerm);
    $('#term-cancel').addEventListener('click', () => $('#term-dialog').close());

    // 삭제 확인 상태는 다른 곳을 누르면 풀린다
    document.addEventListener('click', (e) => {
      if (pendingDeleteId && !e.target.closest('.btn.danger')) {
        pendingDeleteId = null;
        renderVocab();
      }
    });

    store.onChange(() => reloadState().catch((err) => toast(String(err))));

    chrome.tabs.onActivated.addListener(() => loadArticle());
    chrome.tabs.onUpdated.addListener((tabId, info) => {
      if (tabId === article.tabId && info.status === 'complete') loadArticle();
    });
    chrome.runtime.onMessage.addListener((msg, sender) => {
      if (msg?.type === 'eh:found' && sender.tab?.id === article.tabId) {
        article = { tabId: sender.tab.id, ids: msg.ids || [], title: msg.title || '', url: msg.url || '', supported: true };
        renderArticle();
      }
    });

    reloadState().then(loadArticle);
  }

  init();
})();

/**
 * content script 진입점. 저장소 · 하이라이터 · 툴팁을 이어 붙인다.
 *
 *  - 설정(켜기/끄기, 표시 방식), "알아요" 목록, 사용자 용어가 바뀌면 하이라이트를 다시 그린다.
 *  - 단어장이 바뀌면 열린 툴팁의 ★ 상태만 다시 그린다.
 *  - 찾은 용어 목록을 배경(배지)과 사이드 패널("이 기사" 탭)에 알린다.
 *  - 통계: 마주침은 이 페이지에서 용어당 1회, 확인은 툴팁 1초 이상 표시된 용어당 1회,
 *          읽은 기사는 용어가 하나 이상 표시된 페이지당 1회 기록한다.
 */
(function (root) {
  'use strict';

  const EH = root.EH;
  if (!EH || EH.started) return;
  EH.started = true;

  const { store, highlighter, tooltip } = EH;

  let state = {
    settings: { ...store.DEFAULT_SETTINGS },
    vocab: {},
    known: {},
    customTerms: [],
  };
  let termIndex = new Map();

  // 이 페이지에서 이미 기록한 통계 (하이라이트를 다시 그려도 중복으로 세지 않도록 페이지 단위로 유지)
  const page = { encountered: new Set(), viewed: new Set(), articleCounted: false };
  let notifyTimer = null;

  function allTerms() {
    // 기본 사전이 앞에 와야 표기가 겹칠 때 기본 사전이 이긴다
    return [...EH.TERMS, ...state.customTerms];
  }

  function rebuildIndex() {
    termIndex = new Map(allTerms().map((t) => [t.id, t]));
  }

  function warn(err) {
    console.warn('[경제 용어] 저장 실패', err);
  }

  function recordFound(ids) {
    const fresh = ids.filter((id) => !page.encountered.has(id));
    for (const id of fresh) page.encountered.add(id);
    if (fresh.length) store.recordEncounters(fresh);
    if (ids.length && !page.articleCounted) {
      page.articleCounted = true;
      store.recordArticle();
    }
  }

  function recordViewed(id) {
    if (page.viewed.has(id)) return;
    page.viewed.add(id);
    store.recordView();
  }

  /** 배지와 사이드 패널에 찾은 용어 목록을 알린다 (짧게 모아서 한 번). */
  function notifyFound() {
    clearTimeout(notifyTimer);
    notifyTimer = setTimeout(() => {
      if (!store.isAlive()) return;
      const ids = state.settings.enabled ? highlighter.getFoundIds() : [];
      chrome.runtime.sendMessage({ type: 'eh:found', ids, title: document.title, url: location.href }).catch(() => {});
    }, 200);
  }

  function onHighlightUpdate(ids) {
    recordFound(ids);
    notifyFound();
  }

  function applyHighlight() {
    tooltip.hide();
    if (!state.settings.enabled) {
      highlighter.stop();
    } else {
      highlighter.start({
        terms: allTerms(),
        knownIds: Object.keys(state.known),
        mode: state.settings.mode,
        onUpdate: onHighlightUpdate,
      });
    }
    // 용어가 줄어든 경우(알아요, 끄기)에도 배지가 갱신되도록 항상 알린다
    notifyFound();
  }

  async function reload(changedKeys) {
    const affectsHighlight = changedKeys.some(
      (k) => k === 'settings' || k.startsWith('known#') || k.startsWith('custom_'),
    );
    const affectsVocab = changedKeys.some((k) => k.startsWith('vocab#'));
    if (!affectsHighlight && !affectsVocab) return;

    state = await store.loadAll();
    rebuildIndex();
    if (affectsHighlight) applyHighlight();
    else tooltip.refresh();
  }

  // 사이트별 기사 본문 영역. 앞에서부터 찾고, 없으면 일반 선택자 → 페이지 전체 순으로 쓴다.
  const ARTICLE_SELECTORS = [
    '#dic_area', '#newsct_article', '#articleBodyContents', // 네이버
    '.article_view', // 다음
    '#articletxt', // 한국경제
    '.news_cnt_detail_wrap', // 매일경제
    '[itemprop="articleBody"]', 'article',
  ];
  const ARTICLE_MAX_CHARS = 20000;

  /** 요약용 기사 본문 텍스트. 너무 짧은 영역(사진 설명 등)은 건너뛴다. */
  function extractArticle() {
    let text = '';
    for (const sel of ARTICLE_SELECTORS) {
      const el = document.querySelector(sel);
      const t = el ? el.innerText.trim() : '';
      if (t.length >= 200) {
        text = t;
        break;
      }
    }
    if (!text) text = (document.body?.innerText || '').trim();
    text = text.replace(/\n{3,}/g, '\n\n');
    return {
      url: location.href,
      title: document.title,
      text: text.slice(0, ARTICLE_MAX_CHARS),
      truncated: text.length > ARTICLE_MAX_CHARS,
    };
  }

  async function boot() {
    try {
      state = await store.loadAll();
    } catch (err) {
      console.warn('[경제 용어] 저장소를 읽지 못해 기본 설정으로 시작합니다', err);
    }
    rebuildIndex();

    tooltip.init({
      getTerm: (id) => termIndex.get(id),
      isSaved: (id) => id in state.vocab,
      onToggleSave: (id, on) => store.setSaved(id, on).catch(warn),
      onKnown: (id) => store.setKnown(id, true).catch(warn),
      onViewed: recordViewed,
    });

    // 사이드 패널이 열릴 때 "이 기사" 탭 내용을 묻는다
    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      if (msg?.type === 'eh:getArticle') {
        sendResponse(extractArticle());
        return;
      }
      if (msg?.type !== 'eh:getFound') return;
      sendResponse({
        ids: state.settings.enabled ? highlighter.getFoundIds() : [],
        title: document.title,
        url: location.href,
      });
    });

    store.onChange((keys) => reload(keys).catch(warn));
    applyHighlight();
  }

  boot();
})(globalThis);

/**
 * 용어 툴팁 (F3). 마우스를 올린 <eh-term>의 설명과 ★·알아요 버튼을 보여준다.
 *
 *  - Shadow DOM 안에 스타일과 내용을 넣어 뉴스 사이트 CSS의 영향을 받지 않게 한다.
 *  - 용어 → 툴팁으로 마우스를 옮기는 동안에는 닫히지 않는다 (닫기를 잠시 미룸).
 *  - 아래 공간이 부족하면 용어 위쪽에 띄운다.
 *  - 사용자 용어도 표시하므로 내용은 모두 textContent로 넣는다 (innerHTML 사용 안 함).
 */
(function (root) {
  'use strict';

  const EH = (root.EH = root.EH || {});

  const SHOW_DELAY = 150;
  const HIDE_DELAY = 250;
  const VIEW_MS = 1000; // 이 시간 이상 보이면 "확인"으로 기록
  const GAP = 8;

  const CSS = `
    :host { all: initial; }
    .card {
      box-sizing: border-box;
      width: max-content;
      min-width: 240px;
      max-width: 340px;
      padding: 14px 16px 12px;
      background: #ffffff;
      color: #1f2937;
      border: 1px solid #d1d5db;
      border-radius: 10px;
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.15);
      font: 14px/1.55 -apple-system, "Segoe UI", "Malgun Gothic", "Apple SD Gothic Neo", sans-serif;
      text-align: left;
      word-break: keep-all;
      overflow-wrap: anywhere;
    }
    .head { display: flex; align-items: center; flex-wrap: wrap; gap: 6px 8px; margin-bottom: 4px; }
    .name { font-size: 16px; font-weight: 700; color: #111827; }
    .badge {
      font-size: 11px; font-weight: 600; line-height: 1.6;
      padding: 0 8px; border-radius: 999px;
      background: #dcfce7; color: #166534;
    }
    .badge.mine { background: #e0e7ff; color: #3730a3; }
    .aliases { font-size: 12px; color: #6b7280; margin-bottom: 6px; }
    .desc { margin: 6px 0 10px; }
    .section { margin: 0 0 8px; }
    .label { display: block; font-size: 11px; font-weight: 700; color: #15803d; margin-bottom: 1px; }
    .text { font-size: 13px; color: #374151; }
    .actions { display: flex; gap: 8px; margin-top: 12px; }
    button {
      all: unset;
      box-sizing: border-box;
      cursor: pointer;
      font: inherit; font-size: 13px; line-height: 1.4;
      padding: 6px 12px;
      border: 1px solid #d1d5db; border-radius: 6px;
      background: #ffffff; color: #374151;
    }
    button:hover { background: #f3f4f6; }
    button:focus-visible { outline: 2px solid #15803d; outline-offset: 2px; }
    button.save.on { background: #fef3c7; border-color: #f59e0b; color: #92400e; }
    .note { margin-top: 10px; font-size: 11px; color: #9ca3af; }
  `;

  let opts = null;
  let host = null;
  let card = null;
  let currentEl = null;
  let currentId = null;
  let showTimer = null;
  let hideTimer = null;
  let viewTimer = null;

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function ensureHost() {
    if (host && host.isConnected) return;
    host = document.createElement('eh-tooltip');
    // 호스트 요소도 사이트 CSS에서 최대한 떼어 놓는다
    host.style.cssText = 'all: initial; position: fixed; top: 0; left: 0; z-index: 2147483647; display: none;';
    const shadow = host.attachShadow({ mode: 'closed' });
    const style = document.createElement('style');
    style.textContent = CSS;
    card = el('div', 'card');
    card.setAttribute('role', 'tooltip');
    card.addEventListener('mouseenter', cancelHide);
    card.addEventListener('mouseleave', scheduleHide);
    card.addEventListener('click', onCardClick);
    shadow.append(style, card);
    document.documentElement.append(host);
  }

  function section(label, text) {
    const wrap = el('div', 'section');
    wrap.append(el('span', 'label', label), el('div', 'text', text));
    return wrap;
  }

  function render(term) {
    const head = el('div', 'head');
    head.append(el('span', 'name', term.term), el('span', 'badge', term.category));
    if (term.custom) head.append(el('span', 'badge mine', '내 용어'));

    const parts = [head];
    if (term.aliases && term.aliases.length) parts.push(el('div', 'aliases', `= ${term.aliases.join(', ')}`));
    parts.push(el('div', 'desc', term.desc));
    if (term.example) parts.push(section('예시', term.example));
    if (term.impact) parts.push(section('투자에 미치는 영향', term.impact));

    const saved = opts.isSaved(term.id);
    const actions = el('div', 'actions');
    const saveBtn = el('button', saved ? 'save on' : 'save', saved ? '★ 저장됨' : '☆ 단어장에 저장');
    saveBtn.dataset.action = 'save';
    saveBtn.setAttribute('aria-pressed', String(saved));
    const knownBtn = el('button', 'known', '알아요');
    knownBtn.dataset.action = 'known';
    knownBtn.title = '이 용어는 앞으로 밑줄을 긋지 않습니다';
    actions.append(saveBtn, knownBtn);
    parts.push(actions, el('div', 'note', '투자 권유가 아닌 일반적인 설명입니다.'));

    card.replaceChildren(...parts);
  }

  function place(target) {
    // 줄바꿈된 용어는 마지막 줄 대신 첫 줄 기준으로 띄운다
    const r = target.getClientRects()[0] || target.getBoundingClientRect();
    host.style.display = 'block';
    const w = card.offsetWidth;
    const h = card.offsetHeight;
    const vw = document.documentElement.clientWidth;
    const vh = document.documentElement.clientHeight;

    let top = r.bottom + GAP;
    if (top + h > vh - GAP && r.top - GAP - h >= GAP) top = r.top - GAP - h;
    top = Math.max(GAP, Math.min(top, vh - h - GAP));
    const left = Math.max(GAP, Math.min(r.left, vw - w - GAP));

    host.style.top = `${Math.round(top)}px`;
    host.style.left = `${Math.round(left)}px`;
  }

  function isVisible() {
    return !!(host && host.style.display === 'block' && currentId);
  }

  function show(target) {
    const id = target.dataset.termId;
    const term = opts.getTerm(id);
    if (!term) return;
    ensureHost();
    currentEl = target;
    currentId = id;
    render(term);
    place(target);

    clearTimeout(viewTimer);
    viewTimer = setTimeout(() => {
      if (isVisible() && currentId === id && opts.onViewed) opts.onViewed(id);
    }, VIEW_MS);
  }

  function hide() {
    clearTimeout(showTimer);
    clearTimeout(hideTimer);
    clearTimeout(viewTimer);
    if (host) host.style.display = 'none';
    currentEl = null;
    currentId = null;
  }

  function scheduleHide() {
    clearTimeout(hideTimer);
    hideTimer = setTimeout(hide, HIDE_DELAY);
  }

  function cancelHide() {
    clearTimeout(hideTimer);
  }

  function onCardClick(e) {
    const btn = e.target.closest('button');
    if (!btn || !currentId) return;
    const id = currentId;
    if (btn.dataset.action === 'save') {
      const next = !opts.isSaved(id);
      // 저장소 반영을 기다리지 않고 버튼부터 바꾼다
      btn.className = next ? 'save on' : 'save';
      btn.textContent = next ? '★ 저장됨' : '☆ 단어장에 저장';
      btn.setAttribute('aria-pressed', String(next));
      opts.onToggleSave(id, next);
    } else if (btn.dataset.action === 'known') {
      hide();
      opts.onKnown(id);
    }
  }

  function termFromEvent(e) {
    return e.target instanceof Element ? e.target.closest(EH.highlighter.TAG) : null;
  }

  function onMouseOver(e) {
    const target = termFromEvent(e);
    if (!target) return;
    cancelHide();
    if (target === currentEl && isVisible()) return;
    clearTimeout(showTimer);
    showTimer = setTimeout(() => show(target), SHOW_DELAY);
  }

  function onMouseOut(e) {
    const target = termFromEvent(e);
    if (!target || target.contains(e.relatedTarget)) return;
    clearTimeout(showTimer);
    if (isVisible()) scheduleHide();
  }

  /**
   * @param {{
   *   getTerm: (id: string) => object|undefined,
   *   isSaved: (id: string) => boolean,
   *   onToggleSave: (id: string, on: boolean) => void,
   *   onKnown: (id: string) => void,
   *   onViewed?: (id: string) => void,
   * }} options
   */
  function init(options) {
    opts = options;
    document.addEventListener('mouseover', onMouseOver, true);
    document.addEventListener('mouseout', onMouseOut, true);
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') hide();
    });
    // 툴팁은 position: fixed라 스크롤하면 용어와 어긋나므로 닫는다
    addEventListener('scroll', () => isVisible() && hide(), { capture: true, passive: true });
    addEventListener('resize', () => isVisible() && hide(), { passive: true });
  }

  /** 저장 상태가 바뀌었을 때 열린 툴팁을 다시 그린다. 감싼 요소가 사라졌으면 닫는다. */
  function refresh() {
    if (!isVisible()) return;
    if (!currentEl || !currentEl.isConnected) return hide();
    const term = opts.getTerm(currentId);
    if (!term) return hide();
    render(term);
    place(currentEl);
  }

  EH.tooltip = { init, hide, refresh };
})(globalThis);

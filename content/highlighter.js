/**
 * 페이지 텍스트를 훑어 사전 용어를 <eh-term> 요소로 감싼다 (F1, F2).
 *
 *  - 사이트별 본문 선택자를 쓰지 않고 body 전체를 훑되, 제외 영역(SKIP_SELECTOR)은 건너뛴다.
 *  - 글자는 바꾸지 않고 텍스트 노드를 쪼개 감싸기만 한다. 링크 안의 용어도 <a> 안에 그대로 남아 링크 동작이 유지된다.
 *  - 동적으로 추가되는 내용은 MutationObserver로 모아 두었다가 잠시 뒤 한 번에 처리한다.
 */
(function (root) {
  'use strict';

  const EH = (root.EH = root.EH || {});

  const TAG = 'eh-term';
  const DEBOUNCE_MS = 300;

  // 입력창·코드·스크립트·내비게이션 등 하이라이트하지 않을 영역
  const SKIP_SELECTOR = [
    'script', 'style', 'noscript', 'template', 'iframe', 'object', 'canvas', 'svg', 'math',
    'textarea', 'input', 'select', 'option', 'button',
    'code', 'pre', 'kbd', 'samp', 'var',
    'nav', 'footer', 'aside', '[role="navigation"]', '[role="search"]',
    '[contenteditable]:not([contenteditable="false"])',
    '[aria-hidden="true"]',
    TAG, 'eh-tooltip',
  ].join(',');

  let matcher = null;
  let mode = 'first'; // 'first' | 'all'
  let observer = null;
  let pending = new Set();
  let timer = null;
  let onUpdate = null;
  /** 이 페이지에서 찾은 용어 ID → 하이라이트한 횟수 */
  let found = new Map();

  function collectTextNodes(rootNode) {
    if (rootNode.nodeType === Node.TEXT_NODE) {
      const parent = rootNode.parentElement;
      return parent && !parent.closest(SKIP_SELECTOR) ? [rootNode] : [];
    }
    if (rootNode.nodeType !== Node.ELEMENT_NODE || rootNode.closest(SKIP_SELECTOR)) return [];

    const nodes = [];
    const walker = document.createTreeWalker(rootNode, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (node.nodeType === Node.ELEMENT_NODE) {
          // REJECT는 하위 트리 전체를 건너뛴다
          return node.matches(SKIP_SELECTOR) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP;
        }
        const v = node.nodeValue;
        return v && v.length >= 2 && /\S/.test(v) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
      },
    });
    while (walker.nextNode()) nodes.push(walker.currentNode);
    return nodes;
  }

  function wrapMatches(textNode, matches) {
    const text = textNode.nodeValue;
    const frag = document.createDocumentFragment();
    let last = 0;
    for (const m of matches) {
      if (m.start > last) frag.append(text.slice(last, m.start));
      const el = document.createElement(TAG);
      el.dataset.termId = m.id;
      el.textContent = text.slice(m.start, m.end);
      frag.append(el);
      last = m.end;
    }
    if (last < text.length) frag.append(text.slice(last));
    textNode.replaceWith(frag);
  }

  function processRoots(roots) {
    if (!matcher) return;
    const t0 = performance.now();
    let wrapped = 0;

    for (const r of roots) {
      if (!r.isConnected) continue;
      for (const node of collectTextNodes(r)) {
        let matches = matcher.findMatches(node.nodeValue);
        if (mode === 'first') {
          matches = matches.filter((m) => {
            if (found.has(m.id)) return false;
            found.set(m.id, 0); // 같은 텍스트 노드 안 두 번째 등장도 거르도록 바로 표시
            return true;
          });
        }
        if (!matches.length) continue;
        for (const m of matches) found.set(m.id, (found.get(m.id) || 0) + 1);
        wrapMatches(node, matches);
        wrapped += matches.length;
      }
    }

    // 방금 우리가 바꾼 DOM 변경은 다시 처리하지 않도록 버린다
    if (observer) observer.takeRecords();

    const ms = performance.now() - t0;
    if (wrapped) console.debug(`[경제 용어] ${wrapped}개 표시, ${ms.toFixed(1)}ms`);
    if (wrapped && onUpdate) onUpdate(getFoundIds());
  }

  function flushPending() {
    timer = null;
    const roots = [...pending];
    pending = new Set();
    processRoots(roots);
  }

  function handleMutations(records) {
    for (const r of records) {
      for (const n of r.addedNodes) {
        if (n.nodeType === Node.ELEMENT_NODE || n.nodeType === Node.TEXT_NODE) pending.add(n);
      }
    }
    if (pending.size && !timer) timer = setTimeout(flushPending, DEBOUNCE_MS);
  }

  function unwrapAll() {
    const parents = new Set();
    for (const el of document.querySelectorAll(TAG)) {
      const parent = el.parentNode;
      if (!parent) continue;
      el.replaceWith(document.createTextNode(el.textContent));
      parents.add(parent);
    }
    // 쪼갰던 텍스트 노드를 다시 합친다
    for (const p of parents) p.normalize();
    if (observer) observer.takeRecords();
  }

  function getFoundIds() {
    return [...found.keys()].filter((id) => found.get(id) > 0);
  }

  /**
   * @param {{terms: Array, knownIds?: Iterable<string>, mode?: 'first'|'all', onUpdate?: (ids: string[]) => void}} options
   */
  function start(options) {
    stop();
    matcher = EH.createMatcher(options.terms, { excludeIds: options.knownIds });
    mode = options.mode === 'all' ? 'all' : 'first';
    onUpdate = options.onUpdate || null;
    found = new Map();

    if (!document.body) return;
    observer = new MutationObserver(handleMutations);
    observer.observe(document.body, { childList: true, subtree: true });
    processRoots([document.body]);
  }

  /** 하이라이트를 모두 지우고 감시를 멈춘다. */
  function stop() {
    if (observer) observer.disconnect();
    observer = null;
    if (timer) clearTimeout(timer);
    timer = null;
    pending = new Set();
    unwrapAll();
    matcher = null;
    found = new Map();
  }

  EH.highlighter = { start, stop, getFoundIds, TAG };
})(globalThis);

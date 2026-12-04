/**
 * 용어 매칭 로직. DOM을 쓰지 않으므로 Node 테스트에서도 그대로 실행된다.
 *
 * 설계
 *  - 모든 표기(대표 표기 + 별칭)를 긴 것부터 정렬해 정규식 하나로 합친다.
 *    → 텍스트를 한 번만 훑고, 겹칠 때는 긴 용어가 이긴다("스트레스 DSR" > "DSR").
 *  - 표기 안의 공백은 \s+ 로 바꿔 줄바꿈·NBSP·여러 칸 공백에도 맞춘다.
 *  - 정규식이 찾은 후보를 아래 규칙으로 다시 거른다(오탐 방지, F2).
 *      1) 영문·숫자로 시작/끝나는 표기는 앞뒤가 영문·숫자면 무시 (PERSON 속 PER).
 *         단, 끝에 붙은 복수형 s 하나는 허용 (ETFs).
 *      2) 용어별 exclude 단어 안에 들어 있으면 무시 (복리후생 속 복리).
 *  - 후보가 탈락하면 같은 위치 다음 글자부터 다시 찾는다.
 */
(function (root) {
  'use strict';

  const ASCII_ALNUM = /[A-Za-z0-9]/;

  function isAsciiAlnum(ch) {
    return typeof ch === 'string' && ch.length > 0 && ASCII_ALNUM.test(ch);
  }

  function escapeRegExp(s) {
    return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function normalizeSpaces(s) {
    return s.replace(/\s+/g, ' ').trim();
  }

  /**
   * @param {Array} terms  사전 항목 배열 (data/terms.js 구조)
   * @param {{excludeIds?: Iterable<string>}} [options]  excludeIds: 하이라이트에서 뺄 용어 ID("알아요" 등)
   */
  function createMatcher(terms, options = {}) {
    const excludeIds = new Set(options.excludeIds || []);
    /** 정규화된 표기 → { id, exclude, asciiStart, asciiEnd } */
    const surfaces = new Map();

    for (const t of terms || []) {
      if (!t || !t.id || excludeIds.has(t.id)) continue;
      for (const raw of [t.term, ...(t.aliases || [])]) {
        if (typeof raw !== 'string') continue;
        const s = normalizeSpaces(raw);
        // 한 글자 표기는 오탐이 너무 많아 받지 않는다. 같은 표기가 겹치면 먼저 나온 용어가 이긴다.
        if (s.length < 2 || surfaces.has(s)) continue;
        surfaces.set(s, {
          id: t.id,
          exclude: (t.exclude || []).map(normalizeSpaces).filter(Boolean),
          asciiStart: isAsciiAlnum(s[0]),
          asciiEnd: isAsciiAlnum(s[s.length - 1]),
        });
      }
    }

    const sorted = [...surfaces.keys()].sort((a, b) => b.length - a.length);
    const pattern = sorted.map((s) => escapeRegExp(s).replace(/ /g, '\\s+')).join('|');
    const regex = sorted.length ? new RegExp(pattern, 'g') : null;

    function passesBoundary(text, start, end, info) {
      if (info.asciiStart && isAsciiAlnum(text[start - 1])) return false;
      if (info.asciiEnd && isAsciiAlnum(text[end])) {
        // 복수형 s 하나만 허용: "ETFs" → ETF 매칭, "ETFss"/"PERSON" → 탈락
        if (!(text[end] === 's' && !isAsciiAlnum(text[end + 1]))) return false;
      }
      return true;
    }

    function insideExcludedWord(text, start, surface, info) {
      for (const word of info.exclude) {
        let k = word.indexOf(surface);
        while (k !== -1) {
          const from = start - k;
          if (from >= 0 && text.startsWith(word, from)) return true;
          k = word.indexOf(surface, k + 1);
        }
      }
      return false;
    }

    /**
     * @param {string} text
     * @returns {Array<{start:number,end:number,id:string,text:string}>}  겹치지 않고 위치 순으로 정렬됨
     */
    function findMatches(text) {
      const out = [];
      if (!regex || !text) return out;
      regex.lastIndex = 0;
      let m;
      while ((m = regex.exec(text)) !== null) {
        const start = m.index;
        const end = start + m[0].length;
        const key = normalizeSpaces(m[0]);
        const info = surfaces.get(key);
        if (info && passesBoundary(text, start, end, info) && !insideExcludedWord(text, start, key, info)) {
          out.push({ start, end, id: info.id, text: m[0] });
        } else {
          regex.lastIndex = start + 1;
        }
      }
      return out;
    }

    return {
      findMatches,
      /** 등록된 표기 수 (테스트·디버그용) */
      get size() {
        return surfaces.size;
      },
    };
  }

  const EH = (root.EH = root.EH || {});
  EH.createMatcher = createMatcher;

  if (typeof module === 'object' && module.exports) {
    module.exports = { createMatcher };
  }
})(globalThis);

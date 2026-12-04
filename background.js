/**
 * 서비스 워커.
 *  - 툴바 아이콘을 누르면 사이드 패널을 연다 (별도 팝업 없음).
 *  - content script가 보낸 "찾은 용어" 목록으로 탭별 아이콘 배지를 갱신한다.
 *
 * 사이드 패널은 같은 runtime 메시지를 직접 받으므로, 여기서는 배지만 처리한다.
 * 서비스 워커는 언제든 종료될 수 있어 상태를 메모리에 두지 않는다.
 */
'use strict';

chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch((err) => console.error(err));
chrome.action.setBadgeBackgroundColor({ color: '#15803d' });
chrome.action.setBadgeTextColor({ color: '#ffffff' });

chrome.runtime.onMessage.addListener((msg, sender) => {
  if (msg?.type !== 'eh:found' || sender.tab?.id == null) return;
  const n = Array.isArray(msg.ids) ? msg.ids.length : 0;
  chrome.action.setBadgeText({
    tabId: sender.tab.id,
    text: n === 0 ? '' : n > 99 ? '99+' : String(n),
  });
});
